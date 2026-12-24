# 一起提供的第三方套件

架設主機時不需要另外安裝；以下套件的檔案放在這個 repo 裡，都是 MIT 授權。

| 套件 | 版本 | 位置 | 用途 |
| --- | --- | --- | --- |
| [otpauth](https://github.com/hectorm/otpauth)（Héctor Molinero Fernández），內含 [@noble/hashes](https://github.com/paulmillr/noble-hashes) 2.4.0（Paul Miller） | 9.6.0 | `core/src/vendor/otpauth.js` | 兩步驟驗證（Cloudflare、Docker／Node） |
| [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator)（Kazuhiko Arase） | 2.0.4 | `php/web/admin.js`、`core/src/web-assets.ts` 的開頭 | 在瀏覽器產生 QR Code |
| [spomky-labs/otphp](https://github.com/Spomky-Labs/otphp)（Florent Morselli） | 11.6.0 | `php/vendor/spomky-labs/otphp` | 兩步驟驗證（PHP） |
| [paragonie/constant_time_encoding](https://github.com/paragonie/constant_time_encoding)（Paragon Initiative Enterprises、Steve Thomas） | 3.1.5 | `php/vendor/paragonie` | otphp 使用 |
| [psr/clock](https://github.com/php-fig/clock)（PHP-FIG）、[symfony/deprecation-contracts](https://github.com/symfony/deprecation-contracts)（Fabien Potencier） | 1.0.0、3.8.1 | `php/vendor/psr`、`php/vendor/symfony` | otphp 使用 |
| Composer 的自動載入程式（Nils Adermann、Jordi Boggiano） | | `php/vendor/composer` | 載入上面的 PHP 套件 |

PHP 套件的授權全文在各自的資料夾。JavaScript 套件的 MIT 授權全文：

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

更新：JavaScript 套件修改 `package.json` 的版本後執行 `npm install` 與 `npm run build:web`；PHP 套件見 `scripts/vendor-php.sh`。發布前執行 `npm audit` 與 `scripts/vendor-php.sh --check`。
