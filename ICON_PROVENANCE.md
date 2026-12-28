# Иконки расширений

Дополнено 24.10.2026. Иконки — идентификационные обозначения соответствующих
сайтов/проектов, права на них принадлежат правообладателям. Включение в пакет
не означает передачу исключительных прав или поддержку приложения владельцем.

| Пакет | Официальный источник | Подготовка |
| --- | --- | --- |
| Anikage | https://anikage.cc/favicon-96x96.png | Исходный PNG |
| AniTokyo | https://anitokyo.tv/favicon.ico | Единственный ICO-кадр механически сохранён в PNG |
| Kinogo | https://go3.kinogo.cc/favicon.svg | Исходный SVG механически растрирован в PNG 128×128, без перерисовки |
| TMDB | https://www.themoviedb.org/assets/apple-touch-icon-57ed4b3b0450fd5e9a0c20f34e814b82adaa1085c79bdde2f00ca8787b63d2c4.png | Исходный PNG |
| 2Dhive | https://2dhive.com/apple-touch-icon.png | Исходный PNG |
| Shikimori | https://shikimori.io/static/favicons/favicon-192x192.png | Исходный PNG |
| TorrServer | https://raw.githubusercontent.com/YouROK/TorrServer/master/web/public/icon.png | Исходный PNG проекта |

Ранее включённые source icons сохранены. Все источники объявляют
`presentation.icon` в собственном manifest; TorrServer объявляет верхнее `icon`.
Иконки подписываются вместе с остальными файлами, не загружаются с сайтов при
построении карточки. CI проверяет наличие и размер объявленных PNG; приложение
независимо проверяет структуру, CRC, размеры и отсутствие анимации до декодирования.
