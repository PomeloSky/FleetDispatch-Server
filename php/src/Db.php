<?php

declare(strict_types=1);

namespace FleetDispatch;

/**
 * 資料庫連線（PDO）：MySQL 8.0+／MariaDB 10.6+（正式使用）或 SQLite（測試與很小的主機）。
 *
 * 寫入一律在 transaction() 中進行，交易一開始先取得「全主機寫入鎖」：
 * - SQLite：BEGIN IMMEDIATE（同一時間只有一個寫入者）。
 * - MySQL：交易的第一句是 `SELECT v FROM fd_meta WHERE k = 'seq' FOR UPDATE`（鎖住序號那一列）。
 * 所以每筆寫入都取得唯一、依提交順序遞增的序號；授權與最後寫入者勝也都以鎖定之後讀到的最新狀態判斷，
 * 並行的請求不會互相覆蓋。所有 SQL 都是參數化查詢。
 */
final class Db
{
    /**
     * 資料表版本：1（1.0–1.1）、2（1.2.0：每筆資料的 revision、修改前後歷史、已處理事件）、3（1.2.0：網頁登入的期限）、
     * 4（1.3.0：裝置的 App 版本與同步時間、稽核紀錄的結果、兩步驟驗證）。
     */
    public const SCHEMA_VERSION = 4;

    /** 1.3.0 新增的資料表。 */
    private const V4_TABLES = ['fd_totp', 'fd_recovery_codes'];
    /** 1.3.0 新增的欄位：[資料表, 欄位, SQLite 型別, MySQL 型別]。 */
    private const V4_COLUMNS = [
        ['fd_devices', 'client_version', 'TEXT', 'VARCHAR(40) NULL'],
        ['fd_devices', 'client_os', 'TEXT', 'VARCHAR(40) NULL'],
        ['fd_devices', 'last_sync_at', 'INTEGER', 'BIGINT NULL'],
        ['fd_devices', 'last_write_at', 'INTEGER', 'BIGINT NULL'],
        ['fd_devices', 'mfa_at', 'INTEGER', 'BIGINT NULL'],
        ['fd_audit', 'outcome', "TEXT NOT NULL DEFAULT 'ok'", "VARCHAR(16) NOT NULL DEFAULT 'ok'"],
    ];

    /** 1.2.0 新增的資料表（從版本 1 遷移時，從結構檔取出這些敘述執行）。 */
    private const V2_TABLES = ['fd_record_history', 'fd_processed_events'];

    private const TABLES = ['fd_meta', 'fd_records', 'fd_devices', 'fd_pairing_codes', 'fd_audit', 'fd_locations', 'fd_attempts'];

    /** 自動建立的 SQLite 資料夾裡放的 .htaccess（Apache：禁止從網站直接下載資料庫檔案）。 */
    private const DENY_HTACCESS = "<IfModule mod_authz_core.c>\n    Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n    Order allow,deny\n    Deny from all\n</IfModule>\n";

    /** 交易中目前的序號（已鎖定）；不在交易中時為 null。 */
    private ?int $txSeq = null;

    private function __construct(
        /** mysql 或 sqlite */
        public readonly string $driver,
        private readonly \PDO $pdo,
        /** SQLite 檔案路徑（升級前備份用）；MySQL 為 null。 */
        private readonly ?string $sqlitePath = null,
    ) {
    }

    /** $readOnly：升級預檢用，不建立檔案、不切換模式，資料庫也拒絕寫入。 */
    public static function connect(Config $config, bool $readOnly = false): self
    {
        $options = [
            \PDO::ATTR_ERRMODE => \PDO::ERRMODE_EXCEPTION,
            \PDO::ATTR_DEFAULT_FETCH_MODE => \PDO::FETCH_ASSOC,
            \PDO::ATTR_STRINGIFY_FETCHES => false,
        ];
        $dsn = $config->dsn;
        $sqlite = str_starts_with($dsn, 'sqlite:');
        $driver = $sqlite ? 'pdo_sqlite' : 'pdo_mysql';
        if (!extension_loaded($driver)) {
            throw new SetupError("PHP 沒有啟用 {$driver} 擴充功能（請在主機的 PHP 設定中啟用）");
        }
        try {
            if ($sqlite && $readOnly) {
                $file = substr($dsn, strlen('sqlite:'));
                $options[\PDO::ATTR_TIMEOUT] = 5;
                // 還沒有資料庫（新安裝）：以空白的記憶體資料庫檢查，不建立檔案
                $exists = is_file($file);
                if ($exists) {
                    $options[\PDO::SQLITE_ATTR_OPEN_FLAGS] = \PDO::SQLITE_OPEN_READONLY;
                }
                return new self('sqlite', new \PDO($exists ? $dsn : 'sqlite::memory:', null, null, $options), $file);
            }
            if ($sqlite) {
                self::prepareSqliteDir(substr($dsn, strlen('sqlite:')));
                self::keepPrivate(substr($dsn, strlen('sqlite:')));
                $options[\PDO::ATTR_TIMEOUT] = 5;
                $pdo = new \PDO($dsn, null, null, $options);
                $pdo->exec('PRAGMA busy_timeout = 5000');
                try {
                    // WAL：讀取不會被寫入擋住（與 Docker 版相同）。切換失敗（例如檔案系統不支援）時維持原本的模式。
                    $pdo->exec('PRAGMA journal_mode = WAL');
                } catch (\PDOException) {
                }
                $pdo->exec('PRAGMA synchronous = NORMAL');
                return new self('sqlite', $pdo, substr($dsn, strlen('sqlite:')));
            }
            // 一律用 utf8mb4（中文以外也能存表情符號等 4 位元組字元）。
            if (preg_match('/(^|;)\s*charset\s*=/i', substr($dsn, strlen('mysql:'))) === 1) {
                $dsn = (string) preg_replace('/charset\s*=[^;]*/i', 'charset=utf8mb4', $dsn);
            } else {
                $dsn .= (str_ends_with($dsn, ';') ? '' : ';') . 'charset=utf8mb4';
            }
            // 伺服器端的預備陳述式：浮點數、整數以原生型別往返，LIMIT ? 也能綁定整數。
            $options[\PDO::ATTR_EMULATE_PREPARES] = false;
            $options[\PDO::ATTR_TIMEOUT] = 10;
            $pdo = new \PDO($dsn, $config->dbUser, $config->dbPassword, $options);
            // 嚴格模式（資料過長時報錯而不是截斷）；沒有 InnoDB 時建表失敗，而不是改用不支援交易的引擎。
            $pdo->exec("SET SESSION sql_mode = 'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION'");
            if ($readOnly) {
                $pdo->exec('SET SESSION TRANSACTION READ ONLY');
            }
            return new self('mysql', $pdo);
        } catch (\PDOException $e) {
            // PDO 的錯誤訊息可能含主機名稱與帳號，只寫進日誌，不回給用戶端。
            error_log('[fleetdispatch-server] 無法連線到資料庫：' . $e->getMessage());
            throw new SetupError('無法連線到資料庫（請檢查 config.php 的 db 設定，以及資料庫是否正在執行）');
        }
    }

    /** SQLite 的資料夾不存在時建立（並加上禁止網站直接存取的 .htaccess）。 */
    /**
     * SQLite 檔案所在的資料夾：不存在時建立；禁止網站直接存取的 .htaccess 與空白 index.html 缺少時補上
     * （資料夾可能由其他方式建立，例如手動或安裝精靈）。
     */
    public static function prepareSqliteDir(string $path): void
    {
        if ($path === '' || $path === ':memory:' || str_starts_with($path, 'file:')) {
            return;
        }
        $dir = dirname($path);
        if (!is_dir($dir) && !@mkdir($dir, 0770, true) && !is_dir($dir)) {
            return; // 交給 PDO 回報無法開啟
        }
        if (!is_file($dir . '/.htaccess')) {
            @file_put_contents($dir . '/.htaccess', self::DENY_HTACCESS);
        }
        if (!is_file($dir . '/index.html')) {
            @file_put_contents($dir . '/index.html', '');
        }
    }

    /**
     * 資料庫、-wal、-shm 與升級前的備份只有執行 PHP 的帳號可以讀寫（0600；1.3.0）。還沒有資料庫時先建立空的檔案，
     * 之後 SQLite 建立的 -wal、-shm 與它的權限相同。不能修改時（不是擁有者、檔案系統不支援）只寫進日誌、每天最多一次，主機照常執行。
     */
    public static function keepPrivate(string $path): void
    {
        if ($path === '' || $path === ':memory:' || str_starts_with($path, 'file:') || PHP_OS_FAMILY === 'Windows') {
            return;
        }
        if (!file_exists($path)) {
            $new = @fopen($path, 'x');
            if ($new !== false) {
                fclose($new);
                @chmod($path, 0600);
            }
            return;
        }
        if (self::isPrivate($path)) {
            return;
        }
        $name = basename($path);
        foreach (@scandir(dirname($path)) ?: [] as $f) {
            $file = dirname($path) . '/' . $f;
            if (is_file($file) && !is_link($file) && ($f === "{$name}-wal" || $f === "{$name}-shm" || str_starts_with($f, "{$name}.before-v"))) {
                @chmod($file, 0600);
            }
        }
        // 資料庫檔案最後才改：中途停止時，下一個請求會再處理一次
        @chmod($path, 0600);
        clearstatcache(true, $path);
        $marker = $path . '.permissions-warning';
        if (!self::isPrivate($path) && (!is_file($marker) || time() - (int) @filemtime($marker) > 86400)) {
            @touch($marker);
            error_log("[fleetdispatch-server] 警告：不能限制 {$path} 的權限，主機上的其他帳號可能讀得到；請確認檔案的擁有者與檔案系統（docs/deployment-security.md §5）");
        }
    }

    private static function isPrivate(string $path): bool
    {
        $mode = @fileperms($path);
        return $mode === false || ($mode & 0077) === 0;
    }

    // ───────── 查詢 ─────────

    /**
     * @param list<mixed> $params
     */
    private function execute(string $sql, array $params): \PDOStatement
    {
        $st = $this->pdo->prepare($sql);
        $i = 1;
        foreach ($params as $p) {
            if ($p === null) {
                $st->bindValue($i, null, \PDO::PARAM_NULL);
            } elseif (is_int($p)) {
                $st->bindValue($i, $p, \PDO::PARAM_INT);
            } elseif (is_bool($p)) {
                $st->bindValue($i, $p ? 1 : 0, \PDO::PARAM_INT);
            } elseif (is_float($p)) {
                // PDO 會依 precision 設定（預設 14 位有效數字）把浮點數轉成字串而失去精度；
                // var_export 依 serialize_precision（啟動時設為 -1）輸出可完整還原的最短表示法，且不受地區設定影響。
                $st->bindValue($i, var_export($p, true), \PDO::PARAM_STR);
            } else {
                $st->bindValue($i, (string) $p, \PDO::PARAM_STR);
            }
            $i++;
        }
        $st->execute();
        return $st;
    }

    /**
     * 執行寫入，回傳受影響的列數（MySQL 是「實際改變」的列數）。
     *
     * @param list<mixed> $params
     */
    public function run(string $sql, array $params = []): int
    {
        $st = $this->execute($sql, $params);
        $n = $st->rowCount();
        $st->closeCursor();
        return $n;
    }

    /**
     * @param list<mixed> $params
     * @return list<array<string, mixed>>
     */
    public function all(string $sql, array $params = []): array
    {
        $st = $this->execute($sql, $params);
        $rows = $st->fetchAll(\PDO::FETCH_ASSOC);
        $st->closeCursor();
        return $rows;
    }

    /**
     * @param list<mixed> $params
     * @return array<string, mixed>|null
     */
    public function first(string $sql, array $params = []): ?array
    {
        $st = $this->execute($sql, $params);
        $row = $st->fetch(\PDO::FETCH_ASSOC);
        $st->closeCursor();
        return $row === false ? null : $row;
    }

    /**
     * 第一列第一欄；沒有資料時回傳 null。
     *
     * @param list<mixed> $params
     */
    public function value(string $sql, array $params = []): mixed
    {
        $row = $this->first($sql, $params);
        return $row === null ? null : reset($row);
    }

    /**
     * 逐列讀取（快照用；不必把整個結果轉成陣列）。迴圈中不要再執行其他查詢。
     *
     * @param list<mixed> $params
     * @return \Generator<int, array<string, mixed>>
     */
    public function iterate(string $sql, array $params = []): \Generator
    {
        $st = $this->execute($sql, $params);
        try {
            while (($row = $st->fetch(\PDO::FETCH_ASSOC)) !== false) {
                yield $row;
            }
        } finally {
            $st->closeCursor();
        }
    }

    // ───────── 交易與序號 ─────────

    /**
     * 在交易中執行（先取得全主機寫入鎖）。$fn 拋出例外時回滾；遇到死結、鎖等待逾時或資料庫忙碌時整個重試（最多 3 次），
     * 所以 $fn 只能做資料庫操作，不能有其他副作用。
     *
     * @template T
     * @param callable(): T $fn
     * @return T
     */
    public function transaction(callable $fn): mixed
    {
        for ($attempt = 1; ; $attempt++) {
            try {
                $this->begin();
                $result = $fn();
                $this->commit();
                return $result;
            } catch (\Throwable $e) {
                $this->rollBack();
                if ($attempt < 3 && $this->isRetryable($e)) {
                    usleep(random_int(10000, 50000) * $attempt);
                    continue;
                }
                throw $e;
            }
        }
    }

    private function begin(): void
    {
        if ($this->driver === 'sqlite') {
            $this->pdo->exec('BEGIN IMMEDIATE');
            $seq = $this->value("SELECT v FROM fd_meta WHERE k = 'seq'");
        } else {
            $this->pdo->beginTransaction();
            // 交易的第一句必須是鎖定讀取：InnoDB 的一致性快照在第一次「非鎖定」讀取時才建立，
            // 所以之後的讀取都會看到取得鎖之前已提交的最新資料。
            $seq = $this->value("SELECT v FROM fd_meta WHERE k = 'seq' FOR UPDATE");
        }
        if ($seq === null) {
            throw new \RuntimeException('fd_meta 缺少 seq');
        }
        $this->txSeq = (int) $seq;
    }

    private function commit(): void
    {
        if ($this->driver === 'sqlite') {
            $this->pdo->exec('COMMIT');
        } else {
            $this->pdo->commit();
        }
        $this->txSeq = null;
    }

    private function rollBack(): void
    {
        $this->txSeq = null;
        try {
            if ($this->driver === 'sqlite') {
                $this->pdo->exec('ROLLBACK');
            } elseif ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
        } catch (\Throwable) {
            // 交易可能已經被資料庫結束（或根本還沒開始）。
        }
    }

    private function isRetryable(\Throwable $e): bool
    {
        if (!$e instanceof \PDOException) {
            return false;
        }
        $info = is_array($e->errorInfo) ? $e->errorInfo : [];
        $state = (string) ($info[0] ?? $e->getCode());
        $code = (int) ($info[1] ?? 0);
        if ($this->driver === 'mysql') {
            return $state === '40001' || $code === 1213 || $code === 1205; // 死結、鎖等待逾時
        }
        return $code === 5 || $code === 6; // SQLITE_BUSY、SQLITE_LOCKED
    }

    public static function isUniqueViolation(\PDOException $e): bool
    {
        $info = is_array($e->errorInfo) ? $e->errorInfo : [];
        return (string) ($info[0] ?? $e->getCode()) === '23000';
    }

    /** 取得下一個變更序號（只能在 transaction() 中使用）。 */
    public function nextSeq(): int
    {
        if ($this->txSeq === null) {
            throw new \LogicException('nextSeq() 只能在交易中使用');
        }
        $this->txSeq++;
        $this->run("UPDATE fd_meta SET v = ? WHERE k = 'seq'", [(string) $this->txSeq]);
        return $this->txSeq;
    }

    // ───────── 資料表 ─────────

    /**
     * 建立資料表（第一次請求時）與伺服器 ID、名稱、序號；舊版本的資料表逐步遷移到目前版本（1.2.0 起）。
     * 已是目前版本時只多一個查詢。資料表已經手動匯入（帳號沒有建表權限）時不再執行 CREATE TABLE。
     */
    public function ensureSchema(string $schemaDir, string $defaultName): void
    {
        $current = null;
        try {
            $v = $this->value("SELECT v FROM fd_meta WHERE k = 'schema'");
            $current = $v === null ? null : (int) $v;
            if ($current === self::SCHEMA_VERSION) {
                return;
            }
        } catch (\PDOException) {
            // 資料表還不存在：往下建立。
        }
        if ($current !== null && $current > self::SCHEMA_VERSION) {
            // 較新的程式建立的資料庫：不執行，避免以舊的規則寫入（docs/migration.md「降版」）
            throw new SetupError('資料庫是較新版本的程式建立的（資料表版本 ' . $current . '，這個程式最多支援 ' . self::SCHEMA_VERSION
                . '）；請使用較新的程式，或還原升級前的備份');
        }
        if ($current !== null) {
            $this->migrate($schemaDir);
            return;
        }
        $existed = $this->tablesExist();
        if (!$existed) {
            foreach ($this->schemaStatements($schemaDir) as $sql) {
                $this->pdo->exec($sql);
            }
        }
        $insert = $this->driver === 'sqlite'
            ? 'INSERT OR IGNORE INTO fd_meta (k, v) VALUES (?, ?)'
            : 'INSERT INTO fd_meta (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE k = k';
        $rows = [
            ['seq', '0'],
            ['serverId', Crypto::uuid4()],
            ['name', $defaultName],
            ['createdAt', (string) Util::nowMs()],
            // 最後寫入：有這一列表示初始化完成。手動匯入的資料表沒有版本紀錄：依實際的欄位判斷，之後的遷移只補缺少的部分
            ['schema', (string) ($existed ? $this->detectVersion() : self::SCHEMA_VERSION)],
        ];
        foreach ($rows as [$k, $v]) {
            $this->run($insert, [$k, $v]);
        }
        // 舊版建立的資料表（手動匯入 1.1 的結構檔）：補上新版本的欄位與資料表
        $this->migrate($schemaDir);
    }

    /** 目前資料庫的結構版本（還沒初始化時為 0）。 */
    public function schemaVersion(): int
    {
        try {
            return (int) ($this->value("SELECT v FROM fd_meta WHERE k = 'schema'") ?? 0);
        } catch (\PDOException) {
            return 0;
        }
    }

    /**
     * 結構遷移（1.2.0 起）：逐步升級，每一步都可以重複執行，完成後才更新版本。
     * - SQLite：以檔案鎖讓同時進來的請求只有一個備份與升級，其他的等它完成；升級前先以 VACUUM INTO 備份資料庫檔案；
     *   整步在 BEGIN IMMEDIATE 的交易中（DDL 可回滾）。
     * - MySQL：DDL 會自動提交，以 GET_LOCK 避免兩個請求同時遷移，並逐項檢查是否已完成；升級前請自行備份（mysqldump）。
     */
    private function migrate(string $schemaDir): void
    {
        $from = $this->schemaVersion();
        if ($from >= self::SCHEMA_VERSION) {
            return;
        }
        if ($this->driver === 'sqlite') {
            $this->exclusively(function () use ($schemaDir): void {
                // 等到鎖之後重新讀取：前一個請求可能已經完成（備份必須是升級前的內容）
                $from = $this->schemaVersion();
                if ($from >= self::SCHEMA_VERSION) {
                    return;
                }
                $this->backupSqlite($from);
                $this->pdo->exec('BEGIN IMMEDIATE');
                try {
                    $this->migrateSteps($schemaDir);
                    $this->pdo->exec('COMMIT');
                } catch (\Throwable $e) {
                    $this->pdo->exec('ROLLBACK');
                    throw $e;
                }
            });
            return;
        }
        if ((int) $this->value("SELECT GET_LOCK('fleetdispatch_migrate', 30)") !== 1) {
            throw new SetupError('資料庫正在升級，請稍後再試');
        }
        try {
            $this->migrateSteps($schemaDir);
        } catch (\PDOException $e) {
            if (in_array((int) ($e->errorInfo[1] ?? 0), [1142, 1044, 1227], true)) {
                error_log('[fleetdispatch-server] ' . $e->getMessage());
                throw new SetupError('資料庫帳號沒有升級需要的權限：請加上 CREATE、ALTER、INDEX 權限後重新整理，或依 docs/migration.md 手動匯入新的欄位與資料表');
            }
            throw $e;
        } finally {
            $this->value("SELECT RELEASE_LOCK('fleetdispatch_migrate')");
        }
    }

    /** SQLite 資料庫的檔案路徑；記憶體資料庫與 file: 網址是 null。 */
    private function sqliteFile(): ?string
    {
        $path = $this->sqlitePath;
        return $path === null || $path === '' || $path === ':memory:' || str_starts_with($path, 'file:') ? null : $path;
    }

    /** 同一個 SQLite 資料庫同時只有一個請求執行 $fn（`<資料庫>.upgrade.lock`，完成後刪除）；主機不支援檔案鎖時直接執行。 */
    private function exclusively(callable $fn): void
    {
        $file = $this->sqliteFile();
        $lock = $file === null ? false : @fopen($file . '.upgrade.lock', 'c');
        if ($lock !== false) {
            @flock($lock, LOCK_EX);
        }
        try {
            $fn();
        } finally {
            if ($lock !== false) {
                // 先刪除再放開：等在這個鎖的請求會看到新的版本，不會再升級一次
                @unlink($file . '.upgrade.lock');
                @flock($lock, LOCK_UN);
                fclose($lock);
            }
        }
    }

    private function migrateSteps(string $schemaDir): void
    {
        // 在鎖內重新讀取：另一個請求可能已經完成
        $from = $v = $this->schemaVersion();
        if ($v < 2) {
            if (!$this->hasColumn('fd_records', 'revision')) {
                $this->pdo->exec($this->driver === 'sqlite'
                    ? 'ALTER TABLE fd_records ADD COLUMN revision INTEGER NOT NULL DEFAULT 0'
                    : 'ALTER TABLE fd_records ADD COLUMN revision BIGINT NOT NULL DEFAULT 0');
            }
            $this->createTables($schemaDir, self::V2_TABLES);
            // 既有資料的版本從 1 開始（之後的寫入再加 1）
            $this->run('UPDATE fd_records SET revision = 1 WHERE revision = 0');
            // 1.0–1.1 的稽核摘要含駕駛人的個資（證號、電話、備註）：清除摘要，保留誰、何時、做了什麼（docs/audit-history.md）
            $this->run("UPDATE fd_audit SET summary = '' WHERE entity = 'driver'");
            $this->run("UPDATE fd_meta SET v = '2' WHERE k = 'schema'");
            error_log('[fleetdispatch-server] 資料表已由版本 ' . $v . ' 升級到 2');
            $v = 2;
        }
        if ($v < 3) {
            // 網頁管理以 Cookie 登入的種類與期限（docs/security-review.md §1）
            if (!$this->hasColumn('fd_devices', 'web_session')) {
                $this->pdo->exec($this->driver === 'sqlite'
                    ? 'ALTER TABLE fd_devices ADD COLUMN web_session TEXT'
                    : 'ALTER TABLE fd_devices ADD COLUMN web_session VARCHAR(16) NULL');
            }
            if (!$this->hasColumn('fd_devices', 'session_until')) {
                $this->pdo->exec($this->driver === 'sqlite'
                    ? 'ALTER TABLE fd_devices ADD COLUMN session_until INTEGER'
                    : 'ALTER TABLE fd_devices ADD COLUMN session_until BIGINT NULL');
            }
            if ($this->driver === 'mysql') {
                // 修改的欄位清單可能超過 TEXT 的 64 KB（欄位很多的內容）；SQLite 沒有長度限制
                $this->pdo->exec('ALTER TABLE fd_record_history MODIFY changed_fields MEDIUMTEXT NULL');
            }
            // 1.0–1.1 的網頁管理把權杖存在瀏覽器：不再延長，最多再用 30 天（期間內開啟網頁管理會自動換成 Cookie）
            $cap = Util::nowMs() + WebSession::LEGACY_WEB_TTL_MS;
            $this->run(
                "UPDATE fd_devices SET token_expires_at = ? WHERE platform = 'web' AND web_session IS NULL AND revoked_at IS NULL AND token_expires_at > ?",
                [$cap, $cap],
            );
            $this->run("UPDATE fd_meta SET v = '3' WHERE k = 'schema'");
            error_log('[fleetdispatch-server] 資料表已由版本 ' . $v . ' 升級到 3');
            $v = 3;
        }
        if ($v < 4) {
            foreach (self::V4_COLUMNS as [$table, $column, $sqlite, $mysql]) {
                if (!$this->hasColumn($table, $column)) {
                    $this->pdo->exec("ALTER TABLE {$table} ADD COLUMN {$column} " . ($this->driver === 'sqlite' ? $sqlite : $mysql));
                }
            }
            $this->createTables($schemaDir, self::V4_TABLES);
            if ($this->driver === 'sqlite') {
                $this->pdo->exec('CREATE INDEX IF NOT EXISTS fd_audit_at ON fd_audit (at)');
            } elseif (!$this->hasIndex('fd_audit', 'fd_audit_at')) {
                $this->pdo->exec('ALTER TABLE fd_audit ADD KEY fd_audit_at (at)');
            }
            $this->run(
                "INSERT INTO fd_audit (at, device_id, device_name, entity, entity_id, operation, summary, outcome) VALUES (?, '', '主機', 'server', '', 'upgrade', ?, 'ok')",
                [Util::nowMs(), json_encode(['from' => $from, 'to' => self::SCHEMA_VERSION])],
            );
            $this->run("UPDATE fd_meta SET v = '4' WHERE k = 'schema'");
            error_log('[fleetdispatch-server] 資料表已由版本 ' . $v . ' 升級到 4');
        }
    }

    /**
     * 執行結構檔中屬於這些資料表的敘述（都是 IF NOT EXISTS，可重複執行）。
     *
     * @param list<string> $tables
     */
    private function createTables(string $schemaDir, array $tables): void
    {
        foreach ($this->schemaStatements($schemaDir) as $sql) {
            foreach ($tables as $table) {
                // 已經存在時略過：只有資料讀寫權限的帳號（手動匯入結構檔）連 CREATE TABLE IF NOT EXISTS 都不能執行
                if ($this->driver === 'mysql' && $this->hasTable($table)) {
                    continue;
                }
                if (preg_match('/\b' . $table . '\b/', $sql) === 1) {
                    $this->pdo->exec($sql);
                    break;
                }
            }
        }
    }

    /** 升級預檢：上一次升級到一半（版本還沒更新，但已經有新版本的欄位或資料表）。 */
    public function hasPartialUpgrade(int $version): bool
    {
        if ($version < 2 && $this->hasTable(self::V2_TABLES[0])) {
            return true;
        }
        foreach (self::V4_TABLES as $table) {
            if ($this->hasTable($table)) {
                return true;
            }
        }
        foreach (self::V4_COLUMNS as [$table, $column]) {
            if ($this->hasColumn($table, $column)) {
                return true;
            }
        }
        return false;
    }

    /**
     * 升級預檢的環境項目：備份方式與空間、資料庫的版本與權限。只讀取。
     *
     * @return list<array{0: string, 1: string, 2: string}>
     */
    public function upgradeEnvironment(bool $pending): array
    {
        $items = [];
        if ($this->driver === 'sqlite') {
            $file = $this->sqliteFile();
            if ($file === null || !is_file($file)) {
                return $items;
            }
            if (!is_writable($file) || !is_writable(dirname($file))) {
                $items[] = ['data-not-writable', 'error', '資料庫檔案或它的資料夾不能寫入：升級前的備份與資料庫都需要寫入。'];
            }
            $size = (int) filesize($file);
            $free = function_exists('disk_free_space') ? @disk_free_space(dirname($file)) : false;
            if ($pending && $free !== false && $free < $size * 2) {
                $items[] = ['disk-space', 'error', sprintf('可用空間不足：升級前的備份需要約 %d MB，目前剩 %d MB。', (int) ceil($size / 1048576), (int) floor($free / 1048576))];
            }
            if ($pending) {
                $items[] = ['backup-automatic', 'info', '啟動新版本時會先自動備份在資料庫的資料夾；仍建議另外保存一份。'];
            }
            return $items;
        }
        $version = (string) $this->value('SELECT VERSION()');
        $maria = stripos($version, 'mariadb') !== false;
        $number = (string) preg_replace('/^(?:5\.5\.5-)?([0-9.]+).*$/s', '$1', $version);
        if (version_compare($number, $maria ? '10.6' : '8.0', '<')) {
            $items[] = ['database-version', 'warning', ($maria ? 'MariaDB ' : 'MySQL ') . $number . ' 比建議的版本舊（MySQL 8.0 或 MariaDB 10.6 以上）。'];
        }
        if ($pending) {
            $items[] = ['backup-manual', 'warning', 'MySQL／MariaDB 不會自動備份：升級前請先以 mysqldump 或主機商的功能備份。'];
            if (!$this->canAlter()) {
                $items[] = ['missing-privileges', 'warning', '看不到這個帳號有 CREATE、ALTER、INDEX 權限：升級期間請先加上，或依 docs/migration.md 手動匯入。'];
            }
        }
        return $items;
    }

    /** 帳號對目前的資料庫有沒有升級需要的權限（SHOW GRANTS；以角色授權時可能看不到）。 */
    private function canAlter(): bool
    {
        $granted = [];
        $name = (string) $this->value('SELECT DATABASE()');
        foreach ($this->all('SHOW GRANTS') as $row) {
            if (preg_match('/^GRANT (.+?) ON (`(?:[^`]|``)*`|\*)\.\*/', (string) reset($row), $m) !== 1) {
                continue;
            }
            // 資料庫名稱可以用 _ 與 % 萬用字元，並以反斜線跳脫
            $pattern = '/^' . preg_replace_callback('/\\\\(.)|([%_])|(.)/su', static fn (array $x): string => ($x[1] ?? '') !== '' ? preg_quote($x[1], '/')
                : (($x[2] ?? '') !== '' ? ($x[2] === '%' ? '.*' : '.') : preg_quote($x[3], '/')), str_replace('``', '`', trim($m[2], '`'))) . '\z/su';
            if ($m[2] === '*' || preg_match($pattern, $name) === 1) {
                $granted = array_merge($granted, array_map('trim', explode(',', $m[1])));
            }
        }
        return in_array('ALL PRIVILEGES', $granted, true) || array_diff(['CREATE', 'ALTER', 'INDEX'], $granted) === [];
    }

    /** 內容不是合法 JSON 的有效資料。MariaDB 的 JSON_VALID 最多只接受 32 層，另外以 PHP 確認，不把巢狀較深的內容當成損壞。 */
    public function corruptRecords(): int
    {
        $where = "FROM fd_records WHERE deleted = 0 AND (payload IS NULL OR json_valid(payload) = 0)";
        $n = (int) $this->value("SELECT COUNT(*) {$where}");
        if ($n === 0 || $this->driver === 'sqlite' || $n > 1000) {
            return $n;
        }
        foreach ($this->all("SELECT payload {$where}") as $r) {
            if (is_string($r['payload']) && json_decode($r['payload'], false, Json::DEPTH) !== null) {
                $n--;
            }
        }
        return $n;
    }

    private function hasIndex(string $table, string $index): bool
    {
        return (int) $this->value(
            'SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?',
            [$table, $index],
        ) > 0;
    }

    public function hasTable(string $table): bool
    {
        try {
            $this->pdo->query("SELECT 1 FROM {$table} WHERE 1 = 0");
            return true;
        } catch (\PDOException) {
            return false;
        }
    }

    /**
     * 主機健康頁（1.3.0）：資料庫的名稱與版本、大小（位元組；無法取得時 null）。只讀取。
     *
     * @return array{database: string, bytes: int|null}
     */
    public function describe(): array
    {
        if ($this->driver === 'sqlite') {
            return [
                'database' => 'SQLite ' . (string) $this->value('SELECT sqlite_version()'),
                'bytes' => (int) $this->value('PRAGMA page_count') * (int) $this->value('PRAGMA page_size'),
            ];
        }
        $version = (string) $this->value('SELECT VERSION()');
        $bytes = $this->value(
            "SELECT SUM(DATA_LENGTH + INDEX_LENGTH) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'fd\\_%'",
        );
        return [
            'database' => (stripos($version, 'mariadb') !== false ? 'MariaDB ' : 'MySQL ') . preg_replace('/^([0-9.]+).*$/s', '$1', $version),
            'bytes' => $bytes === null ? null : (int) $bytes,
        ];
    }

    /**
     * 手動匯入（帳號沒有建表權限時，以 phpMyAdmin 匯入結構檔）的資料表的版本：1.1 的結構檔是 1、1.2.0 是 3、1.3.0 是 4；
     * 是目前版本時不需要遷移（這種帳號通常也沒有 ALTER 權限）。
     */
    private function detectVersion(): int
    {
        if (!$this->hasColumn('fd_records', 'revision')) {
            return 1;
        }
        foreach (self::V2_TABLES as $table) {
            if (!$this->hasTable($table)) {
                return 1;
            }
        }
        if (!$this->hasColumn('fd_devices', 'web_session') || !$this->hasColumn('fd_devices', 'session_until')) {
            return 2;
        }
        foreach (self::V4_TABLES as $table) {
            if (!$this->hasTable($table)) {
                return 3;
            }
        }
        foreach (self::V4_COLUMNS as [$table, $column]) {
            if (!$this->hasColumn($table, $column)) {
                return 3;
            }
        }
        return self::SCHEMA_VERSION;
    }

    private function hasColumn(string $table, string $column): bool
    {
        if ($this->driver === 'sqlite') {
            foreach ($this->all("PRAGMA table_info({$table})") as $c) {
                if ((string) $c['name'] === $column) {
                    return true;
                }
            }
            return false;
        }
        return (int) $this->value(
            'SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
            [$table, $column],
        ) > 0;
    }

    /** SQLite：升級前把資料庫複製一份（與資料庫同一個資料夾，已禁止從網站存取）。 */
    private function backupSqlite(int $from): void
    {
        $path = $this->sqliteFile();
        if ($path === null) {
            return;
        }
        $target = $path . '.before-v' . self::SCHEMA_VERSION . '-' . gmdate('Y-m-d\\TH-i-s\\Z') . '.bak';
        // 先寫到唯一的暫存檔名，完成後才改成 .bak：中斷時不會留下看起來完整的備份
        $partial = $target . '.' . bin2hex(random_bytes(6)) . '.tmp';
        try {
            self::keepPrivate($partial); // 先建立只有自己能讀的空檔案
            $this->pdo->exec('VACUUM INTO ' . $this->pdo->quote($partial));
            if (!@rename($partial, $target)) {
                throw new SetupError('無法建立升級前的備份（請檢查資料庫所在資料夾的權限）');
            }
        } catch (\Throwable $e) {
            @unlink($partial);
            throw $e;
        }
        error_log("[fleetdispatch-server] 資料表將由版本 {$from} 升級到 " . self::SCHEMA_VERSION . "；升級前的備份：{$target}");
    }

    private function tablesExist(): bool
    {
        foreach (self::TABLES as $table) {
            try {
                $this->pdo->query("SELECT 1 FROM {$table} WHERE 1 = 0");
            } catch (\PDOException) {
                return false;
            }
        }
        return true;
    }

    /**
     * 讀取 schema/<driver>.sql，去掉註解行後以分號切成多個敘述。
     *
     * @return list<string>
     */
    private function schemaStatements(string $schemaDir): array
    {
        $text = @file_get_contents($schemaDir . '/' . $this->driver . '.sql');
        if ($text === false) {
            throw new SetupError("找不到資料庫結構檔 schema/{$this->driver}.sql（請確認整個程式資料夾都已上傳）");
        }
        $lines = [];
        foreach (preg_split('/\r\n|\n|\r/', $text) ?: [] as $line) {
            if (!str_starts_with(ltrim($line), '--')) {
                $lines[] = $line;
            }
        }
        $out = [];
        foreach (explode(';', implode("\n", $lines)) as $statement) {
            $statement = trim($statement);
            if ($statement !== '') {
                $out[] = $statement;
            }
        }
        return $out;
    }
}
