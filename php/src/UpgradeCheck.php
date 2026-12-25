<?php

declare(strict_types=1);

namespace FleetDispatch;

/**
 * 升級預檢（1.3.0，docs/migration.md「升級預檢」）：以新版本的程式檢查現有的資料庫，列出版本、將執行的遷移與需要先處理的項目。
 * 只讀取，不寫入任何資料。與 core/src/upgrade-check.ts 相同；以 php/bin/upgrade-check.php 執行。
 */
final class UpgradeCheck
{
    private const STEPS = [
        2 => '每筆資料的版本、修改前後歷史、事件冪等；清除 1.0–1.1 稽核紀錄中駕駛人的個資摘要',
        3 => '網頁管理改用 Cookie 登入；1.1 存在瀏覽器的登入最多再用 30 天',
        4 => '裝置活動、稽核紀錄的結果、兩步驟驗證（只新增欄位與資料表）',
    ];

    /**
     * @return array{serverVersion: string, schemaVersion: int|null, targetSchemaVersion: int, pending: list<array{to: int, description: string}>,
     *   counts: array<string, int>, items: list<array{code: string, level: string, message: string}>, ok: bool}
     */
    public static function run(Db $db): array
    {
        $items = [];
        $add = static function (string $code, string $level, string $message) use (&$items): void {
            $items[] = ['code' => $code, 'level' => $level, 'message' => $message];
        };
        $count = static fn (string $table, string $where = ''): int => $db->hasTable($table) ? (int) $db->value("SELECT COUNT(*) FROM {$table} {$where}") : 0;

        $raw = $db->hasTable('fd_meta') ? $db->value("SELECT v FROM fd_meta WHERE k = 'schema'") : null;
        $version = $raw === null ? null : (is_numeric($raw) ? (int) $raw : 0);
        $fresh = !$db->hasTable('fd_records');
        if ($version === null) {
            if ($fresh) {
                $add('new-install', 'warning', '找不到資料：新安裝時是正常的；升級時請確認 config.php 指向原本的資料庫。');
            } else {
                $add('version-missing', 'warning', '有資料表但沒有版本紀錄（手動匯入的資料表）：第一次啟動時依實際的欄位判斷版本。');
            }
        } elseif ($version < 1) {
            $add('version-invalid', 'error', '資料庫的版本紀錄無法辨識，請先還原正常的備份。');
        } elseif ($version > Db::SCHEMA_VERSION) {
            $add('schema-newer', 'error', "資料庫是較新的程式建立的（資料表版本 {$version}，這個程式最多支援 " . Db::SCHEMA_VERSION . '）：請使用較新的程式，或還原升級前的備份。');
        }

        $pending = [];
        if ($version !== null && $version >= 1) {
            foreach (self::STEPS as $to => $description) {
                if ($to > $version) {
                    $pending[] = ['to' => $to, 'description' => $description];
                }
            }
        }
        if ($pending !== []) {
            if ($db->hasPartialUpgrade((int) $version)) {
                $add('partial-upgrade', 'info', '上一次升級沒有完成：啟動時會從未完成的項目繼續。');
            }
            if ($version < 3) {
                $n = $count('fd_devices', "WHERE platform = 'web' AND revoked_at IS NULL AND token_hash IS NOT NULL");
                if ($n > 0) {
                    $add('legacy-web-logins', 'info', "{$n} 個 1.1 的網頁登入最多再用 30 天；打開網頁管理時會自動換成新的方式。");
                }
            }
        }
        $corrupt = $db->hasTable('fd_records') ? $db->corruptRecords() : 0;
        if ($corrupt > 0) {
            $add('corrupt-records', 'warning', "{$corrupt} 筆資料的內容已經損壞（升級不會修復，也不會刪除）：建議先從備份還原。");
        }
        foreach ($db->upgradeEnvironment($pending !== [] || ($version === null && !$fresh)) as [$code, $level, $message]) {
            $add($code, $level, $message);
        }

        return [
            'serverVersion' => Version::SERVER_VERSION, 'schemaVersion' => $version, 'targetSchemaVersion' => Db::SCHEMA_VERSION, 'pending' => $pending,
            'counts' => ['records' => $count('fd_records', 'WHERE deleted = 0'), 'devices' => $count('fd_devices', 'WHERE revoked_at IS NULL'),
                'audit' => $count('fd_audit'), 'history' => $count('fd_record_history')],
            'items' => $items,
            'ok' => array_filter($items, static fn (array $i): bool => $i['level'] === 'error') === [],
        ];
    }

    /** @param array<string, mixed> $r */
    public static function format(array $r): string
    {
        $level = ['error' => '不能升級', 'warning' => '請先確認', 'info' => '說明'];
        $lines = [
            "FleetDispatch Server {$r['serverVersion']} 升級預檢（只讀取，沒有修改任何資料）",
            '資料表版本：' . ($r['schemaVersion'] ?? '（沒有）') . " → {$r['targetSchemaVersion']}",
            "資料：{$r['counts']['records']} 筆，裝置 {$r['counts']['devices']} 台，稽核 {$r['counts']['audit']} 筆，修改歷史 {$r['counts']['history']} 筆",
            $r['pending'] !== [] ? '啟動新版本時會執行：' : ($r['schemaVersion'] === null ? '第一次啟動時會建立或補齊資料表。' : '不需要遷移資料表。'),
        ];
        foreach ($r['pending'] as $p) {
            $lines[] = "  版本 {$p['to']}：{$p['description']}";
        }
        foreach ($r['items'] as $i) {
            $lines[] = "[{$level[$i['level']]}] {$i['message']}";
        }
        $lines[] = $r['ok'] ? '結果：可以升級。' : '結果：請先處理「不能升級」的項目。';
        return implode(PHP_EOL, $lines);
    }
}
