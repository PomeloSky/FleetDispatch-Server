<?php

declare(strict_types=1);

// 升級預檢（docs/migration.md「升級預檢」）：以新版本的程式檢查現有的資料庫，只讀取。
//   php bin/upgrade-check.php /路徑/config.php [--json]
// 結束代碼：0 可以升級、2 有不能升級的項目、1 無法檢查。

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require dirname(__DIR__) . '/src/fleetdispatch.php';

$args = array_values(array_filter(array_slice($argv, 1), static fn (string $a): bool => $a !== '--json'));
try {
    $db = FleetDispatch\Db::connect(FleetDispatch\Config::load($args[0] ?? dirname(__DIR__) . '/config.php'), true);
    $report = FleetDispatch\UpgradeCheck::run($db);
} catch (Throwable $e) {
    fwrite(STDERR, '無法檢查：' . $e->getMessage() . PHP_EOL);
    exit(1);
}
echo in_array('--json', $argv, true)
    ? json_encode($report, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT) : FleetDispatch\UpgradeCheck::format($report), PHP_EOL;
exit($report['ok'] ? 0 : 2);
