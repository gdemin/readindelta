# ReadInDelta

Расширение для Chrome / Chromium / Яндекс Браузера: одна кнопка — и текущая
статья оказывается в списке для чтения внутри Delta Chat.

Расширение вытаскивает из страницы заголовок, короткий сниппет и первую
нормальную картинку, сжимает картинку и доставляет письмо двумя способами:
через SMTP или напрямую в INBOX через IMAP APPEND. Второй способ надёжнее для
отправки самому себе: Delta Chat создаёт чат с именем фиксированной темы
(`ReadInDelta`) и показывает картинку с подписью. При SMTP поведение зависит от
провайдера (например, mail.ru складывает письма себе в `INBOX/ToMyself`).

```
Chrome / Chromium / Yandex
        │ клик по иконке
        ▼
   extractor.js  ──►  background.js
        │                 │ картинка + метаданные
        │                 ▼
        │        Native Messaging / HTTP
        │                 │
        │                 ▼
        │      readindelta_host.py
        │                 │ SMTP (TLS) / IMAP APPEND
        │                 ▼
        │          ваш почтовый ящик
        │                 │ IMAP
        ▼                 ▼
   попап со статусом   Delta Chat → чат ReadInDelta
```

## Что нужно

- Linux. Chrome и Chromium проверены; Яндекс Браузер поддерживается, при
  проблемах с Native Messaging есть HTTP-режим.
- Python 3.9+.
- ImageMagick (`convert` или `magick`) — для сжатия картинок. Без него
  помощник сможет приложить только готовый JPEG/PNG до 400 КБ.
- Аккаунт Delta Chat на обычной почте (Gmail, свой домен). Для chatmail-релеев
  нужен OpenPGP — это отдельная будущая версия.

## Быстрый старт

### 1. Установить помощника

```bash
cd ~/Документы/opensource/readindelta
./helper/install.sh
```

Скрипт:

- копирует `readindelta_host.py` в `~/.local/share/readindelta/`;
- создаёт `~/.config/readindelta/config.json` с правами `0600`;
- вычисляет ID расширения из `key` в `manifest.json`;
- пишет Native Messaging-манифесты в профили Chrome, Chromium и Яндекс
  Браузера;
- печатает ID расширения и HTTP-токен.

### 2. Загрузить расширение

- Chrome / Chromium: `chrome://extensions` → Developer mode → **Load unpacked**
  → выбрать `~/Документы/opensource/readindelta/extension`.
- Яндекс Браузер: `browser://extensions` (или `chrome://extensions`) → включить
  режим разработчика → **Загрузить распакованное расширение** → та же папка.

ID расширения должен совпасть с тем, что напечатал `install.sh`. Если нет:

```bash
./helper/install.sh --extension-id <фактический-ID>
```

После этого перезагрузите расширение.

### 3. Настроить доставку

Откройте настройки расширения (шестерёнка в попапе или «Настройки» на странице
`chrome://extensions`).

Выберите **способ доставки**:

- **IMAP APPEND** — письмо кладётся прямо в папку `INBOX`; Delta Chat видит его и
  создаёт чат с именем темы. Рекомендуется, если From и To — один и тот же ящик.
- **SMTP** — обычная отправка письма. Для Gmail/своего домена; для mail.ru
  self-send может уйти в `INBOX/ToMyself`, который Delta Chat не смотрит.

#### mail.ru / тот же ящик

| Поле | Значение |
|---|---|
| Способ доставки | `IMAP APPEND` |
| IMAP host | `imap.mail.ru` |
| Порт | `993` |
| Шифрование | `SSL (993)` |
| Логин | `you@mail.ru` |
| Пароль | пароль приложения mail.ru |
| Папка | `INBOX` |
| Отправитель (From) | `you@mail.ru` |
| Получатель (To) | `you@mail.ru` |
| Тема | `ReadInDelta` |

#### Gmail

1. Включите двухфакторную аутентификацию.
2. Создайте **пароль приложения**: https://myaccount.google.com/apppasswords
3. Выберите `SMTP` и заполните:

| Поле | Значение |
|---|---|
| SMTP host | `smtp.gmail.com` |
| Порт | `587` |
| Шифрование | `STARTTLS (587)` |
| Логин | `you@gmail.com` |
| Пароль | пароль приложения (16 символов) |
| Отправитель (From) | `you@gmail.com` |
| Получатель (To) | `you@gmail.com` |
| Тема | `ReadInDelta` |

Обычный пароль Gmail не подойдёт — нужен именно пароль приложения.

#### Свой домен

Укажите SMTP host/port своего провайдера, логин, пароль и адрес. Если сервер
использует SSL на 465 — выберите `SSL (465)`.

### 4. Отправить тест

Нажмите **«Сохранить и отправить тест»**. При `IMAP APPEND` в Delta Chat должен
появиться чат **ReadInDelta** с тестовым сообщением и картинкой. При `SMTP`
проверьте Saved Messages или папки провайдера. Закрепите чат, чтобы он всегда был
под рукой.

### 5. Проверить на статье

Откройте любую статью и нажмите на иконку ReadInDelta. Попап покажет превью и
статус. Через несколько секунд сообщение появится в чате **ReadInDelta** (при
IMAP APPEND) или в папке/чате, который создал провайдер (при SMTP).

## Как выбирается превью

**Заголовок:** `og:title` → `twitter:title` → первый `h1` → `document.title`.

**Сниппет:** собирается из первых нормальных абзацев
`<article>/<main>` до заданной длины (по умолчанию 220, максимум 1000).
Если абзацев нет — используется `og:description` / `meta description`.
Служебные блоки (cookie, подписка, навигация, футер) пропускаются. HTML-сущности
раскодируются, неразрывные и другие Unicode-пробелы заменяются обычными.

**Картинка:**

1. Первая подходящая `<img>` внутри статьи / основного контента с размером не
   меньше заданного (по умолчанию 400×200).
2. Любая подходящая `<img>` на странице.
3. `og:image` / `og:image:secure_url` / `twitter:image` / `link[rel=image_src]` —
   только как запасной вариант, если в статье картинок не нашлось.

Так сделано специально: на RBC, Habr и некоторых других сайтах `og:image` — это
сгенерированная обложка с заголовком на фоне цветов сайта, а не фотография из
статьи. Теперь такая обложка не перебивает первую картинку статьи.

Пропускаются логотипы, иконки, аватары, спрайты, пиксели, SVG и слишком
маленькие картинки. Учитываются `srcset`, `data-src`, `data-original`,
`data-lazy-src` и `<picture>`.

Картинка скачивается в фоне с таймаутом, проверяется через `createImageBitmap`,
затем помощник пережимает её через ImageMagick: максимум 1200×1200, JPEG
quality 82, при необходимости — 900×900/75 и 700×700/70. Цель — не больше
400 КБ. Если картинку не удалось получить, письмо уходит без вложения.

**URL:** `link[rel=canonical]` или текущий адрес; utm-метки удаляются (можно
отключить в настройках).

## Контекстное меню

После перезагрузки расширения появляются два пункта:

- **«ReadInDelta: отправить выделенное»** — выделите текст на странице,
  правый клик → пункт меню. Уйдёт **весь выделенный текст** (до 100 000
  символов), с сохранением переносов строк, плюс URL страницы. HTML-сущности и
  неразрывные пробелы нормализуются.
- **«ReadInDelta: отправить картинку»** — правый клик по картинке → пункт меню.
  Уйдёт именно эта картинка (даже если она меньше обычного порога), а в подписи
  будут заголовок страницы и URL. Помощник сожмёт её до ≤400 КБ.

Оба пункта используют те же настройки доставки и тот же чат **ReadInDelta**.
Результат показывается всплывающей плашкой прямо на странице (исчезает через
~2,5 секунды) и значком на иконке расширения. Системные уведомления не
используются; для меню нужно разрешение `contextMenus`.

## Формат письма

```
From: you@gmail.com
To: you@gmail.com
Subject: ReadInDelta
Message-ID: <...@gmail.com>
X-ReadInDelta: 1
Chat-Version: 1.0

Заголовок статьи

Сниппет статьи...

https://example.com/article

[preview.jpg, image/jpeg]
```

HTML не используется: Delta Chat показывает вложение-картинку и текст-подпись,
а HTML-письмо открывал бы отдельным окном. `X-ReadInDelta` помогает сделать
фильтр в Gmail, если понадобится. `Chat-Version` сообщает Delta Chat, что не
нужно добавлять тему перед текстом — иначе он показывал бы
`ReadInDelta – Заголовок статьи`.

## Куда попадает сообщение

**IMAP APPEND (рекомендуется для self-send).** Письмо с `From` и `To` вашего
адреса кладётся прямо в `INBOX`. Delta Chat видит новое письмо и создаёт чат с
именем темы — при фиксированной теме `ReadInDelta` все статьи попадают в один
чат. Чат можно закрепить; картинка показывается как вложение, текст — как
подпись. Так как отправитель и получатель совпадают, сообщения считаются
исходящими, и счётчика непрочитанных может не быть.

**SMTP self-send.** Провайдер может обработать письмо себе по-своему:
Gmail обычно доставляет в Inbox/Sent, а mail.ru складывает в
`INBOX/ToMyself`, который Delta Chat не смотрит. Поэтому для mail.ru используйте
IMAP APPEND или переместите письмо в INBOX.

Если нужен отдельный входящий чат с непрочитанными:

1. Создайте алиас/второй адрес, например `read@yourdomain` или используйте
   второй ящик (`you@yandex.ru`).
2. Убедитесь, что SMTP-провайдер разрешает отправку с этого адреса
   (в Gmail — «Send mail as», в своём домене — просто ящик).
3. Укажите этот адрес в поле **From** и выберите SMTP. Delta Chat создаст
   отдельный контакт, и у сообщений появится счётчик непрочитанных.
4. Если mail.ru раскладывает письма от этого адреса в `INBOX/Newsletters` или
   `INBOX/Social`, создайте в mail.ru фильтр «From = этот адрес → переместить в
   INBOX» (или «не сортировать»), иначе Delta Chat их не увидит.

**Письма от других адресов.** Delta Chat смотрит только `INBOX`. Если mail.ru
(или другой провайдер) разложил письма по `INBOX/Newsletters`, `INBOX/Social`
или `INBOX/Spam`, Delta Chat их не увидит. Перенесите нужные письма в `INBOX`
или настройте фильтры провайдера. Письма из INBOX от неизвестных отправителей
Delta Chat показывает как **запросы (Requests)** — их нужно принять.

## Native Messaging: где лежат манифесты

`install.sh` пишет `com.readindelta.host.json` в существующие профили:

```
~/.config/google-chrome/NativeMessagingHosts/
~/.config/google-chrome-beta/NativeMessagingHosts/
~/.config/chromium/NativeMessagingHosts/
~/.config/yandex-browser/NativeMessagingHosts/
~/.config/yandex-browser-beta/NativeMessagingHosts/
~/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts/
~/.config/microsoft-edge/NativeMessagingHosts/
~/.config/vivaldi/NativeMessagingHosts/
~/.config/opera/NativeMessagingHosts/
```

Если браузер установлен как Snap/Flatpak, путь может отличаться. В этом случае
используйте HTTP-режим.

## HTTP-режим (запасной)

Если Native Messaging не работает (например, в Яндекс Браузере или в
Snap/Flatpak-сборке):

1. Запустите помощник:

   ```bash
   python3 ~/.local/share/readindelta/readindelta_host.py --http
   ```

   Или установите systemd-юнит:

   ```bash
   mkdir -p ~/.config/systemd/user
   cp ~/Документы/opensource/readindelta/helper/readindelta-http.service ~/.config/systemd/user/
   systemctl --user daemon-reload
   systemctl --user enable --now readindelta-http.service
   ```

2. В настройках расширения выберите транспорт **HTTP (127.0.0.1)**.
3. URL: `http://127.0.0.1:8765/rpc`.
4. Токен: возьмите из `~/.config/readindelta/config.json` (`http.token`) или из
   вывода `install.sh`. Если Native Messaging работает, токен подставляется
   автоматически.

Сервер слушает только `127.0.0.1`, требует `Authorization: Bearer <token>` и
разрешает CORS для extension-origin.

## Диагностика

| Симптом | Что проверить |
|---|---|
| `Native Messaging-помощник не найден` | ID расширения совпадает с `allowed_origins`? Перезапустите `install.sh --extension-id ...` и перезагрузите расширение. |
| `Браузер запретил доступ к помощнику` | То же: несовпадение ID или манифест лежит не в том профиле. |
| `SMTP не принял логин или пароль` | Для Gmail — пароль приложения, не обычный пароль; 2FA включена. |
| `IMAP не принял логин или пароль` | Для mail.ru/Gmail — пароль приложения; проверьте IMAP host/port/SSL. |
| `Не удалось подключиться к SMTP/IMAP` | Host/port/SSL vs STARTTLS; интернет; корпоративный firewall. |
| Тест ушёл, но в Delta Chat нет | При SMTP проверьте «Отправленные» и «Входящие». mail.ru складывает self-send в `INBOX/ToMyself` — используйте **IMAP APPEND**. Delta Chat смотрит только INBOX; проверьте `INBOX/Spam`, `INBOX/Social`, `INBOX/Newsletters`. В Delta Chat должен быть выключен `Принудительное шифрование` для классической почты. |
| Классические письма от других адресов не видны | Delta Chat смотрит только `INBOX`. Письма из `INBOX/Spam`, `INBOX/Social`, `INBOX/Newsletters` он не увидит — перенесите их в INBOX или настройте фильтры mail.ru. Старые письма, обработанные при включённом принудительном шифровании, могли попасть в служебный trash; новые должны появляться. |
| Нет картинки | Сайт отдаёт 403 без Referer, картинка SVG или меньше 400×200. Письмо уйдёт без вложения. |
| Дубли сообщений | Gmail хранит копию в Sent и Inbox; Delta Chat дедуплицирует по Message-ID. Если дубли остаются — напишите, поправим. |
| Яндекс Браузер не видит хост | Переключитесь на HTTP-режим. |

Логи помощника:

```
~/.local/state/readindelta/host.log
```

Логи содержат коды ошибок, но не текст статей и не пароли.

Отладка Native Messaging в Chrome:

```bash
google-chrome --enable-logging=stderr --log-level=1 2>&1 | grep -E 'native_messag|launch_context'
```

## Безопасность и приватность

- Нет сторонних API и облачных сервисов: письмо уходит напрямую через ваш SMTP
  или IMAP APPEND.
- SMTP/IMAP-пароли хранятся только в `~/.config/readindelta/config.json` с
  правами `0600`; расширение их не хранит.
- Страница читается только по клику; содержимое никуда не сохраняется, кроме
  отправленного письма.
- `host_permissions: <all_urls>` нужен только для скачивания картинок с
  произвольных сайтов.
- HTTP-помощник слушает только localhost и требует токен.
- Логи не содержат текста статей и паролей.

## Ограничения

- Пока только обычная почта. Для chatmail-релеев нужен OpenPGP/PGP-MIME —
  это следующий этап, архитектура помощника готова к нему.
- Один получатель. Несколько адресов можно добавить позже.
- Нет HTML-карточки: Delta Chat показывает картинку + подпись. Это его штатное
  отображение вложений.
- При SMTP self-send поведение зависит от провайдера (mail.ru → `INBOX/ToMyself`).
  Для стабильного списка используйте **IMAP APPEND**; тогда статьи попадают в
  чат `ReadInDelta` с непрочитанными. См. раздел «Куда попадает сообщение».
- Расширение не работает на `chrome://`, `file://` и страницах Chrome Web Store.

## Разработка и тесты

### Unit-тесты помощника

```bash
cd ~/Документы/opensource/readindelta/helper
python3 -m unittest -v test_host.py
```

### Тестовые страницы

```bash
cd ~/Документы/opensource/readindelta/extension
python3 -m http.server 18080
```

Откройте:

- `http://127.0.0.1:18080/test/harness.html?page=fixtures/article-og.html` —
  проверка извлечения заголовка/сниппета/кандидатов.
- `http://127.0.0.1:18080/test/image-harness.html?page=fixtures/lazy.html` —
  проверка скачивания и валидации картинки.

Фикстуры:

- `article-og.html` — og-теги и картинка;
- `article-no-og.html` — без og, с логотипом и нормальной картинкой;
- `lazy.html` — `data-src`;
- `no-image.html` — без картинок.

### Ручной чек-лист

- [ ] Статья с `og:image`.
- [ ] RBC/Habr: выбирается первая картинка статьи, а не сгенерированная og-обложка.
- [ ] Статья без `og:image`.
- [ ] Ленивая картинка.
- [ ] Страница без картинок → письмо без вложения.
- [ ] Огромная картинка → JPEG < 400 КБ.
- [ ] `chrome://` / Web Store → понятная ошибка.
- [ ] Неверный SMTP-пароль → ошибка в попапе.
- [ ] Неверный IMAP-пароль → ошибка в попапе.
- [ ] IMAP APPEND → статья в чате `ReadInDelta` с картинкой и непрочитанным.
- [ ] SMTP self-send → статья в чате/Saved Messages (зависит от провайдера).
- [ ] Письмо из `INBOX/Newsletters`, перенесённое в INBOX, → запрос контакта.
- [ ] Помощник не установлен → подсказка про `install.sh`.
- [ ] Повторная отправка того же URL → предупреждение.
- [ ] Контекстное меню на выделении → весь текст + URL в чате ReadInDelta.
- [ ] Контекстное меню на картинке → именно эта картинка + подпись.
- [ ] Уведомление и badge после контекстной отправки.
- [ ] Delta Chat: картинка + заголовок + сниппет + кликабельный URL.
- [ ] Chrome, Chromium, Яндекс (Native и HTTP).

## Удаление

```bash
cd ~/Документы/opensource/readindelta
./helper/install.sh --uninstall          # убрать Native Messaging-манифесты
./helper/install.sh --uninstall --purge  # ещё и удалить конфиг/данные
```

Расширение удаляется на странице `chrome://extensions`.

## Структура

```
readindelta/
  extension/
    manifest.json
    src/
      background.js       фоновая логика, badge, дедупликация
      extractor.js        извлечение заголовка/сниппета/картинок
      image.js            скачивание и валидация картинки
      native.js           Native Messaging / HTTP RPC
      settings.js         настройки расширения
      popup.*             попап
      options.*           страница настроек
    icons/
    test/                 фикстуры и harness-страницы
  helper/
    readindelta_host.py   SMTP / IMAP APPEND + ImageMagick + native/http
    install.sh            установка Native Messaging
    sample.jpg
    config.example.json
    readindelta-http.service
    test_host.py
  README.md
```

## Лицензия

MIT. См. [LICENSE](LICENSE).
