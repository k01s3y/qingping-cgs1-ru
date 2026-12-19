# Компоненты и источники

Qingping CGS1 и SnowApp принадлежат их правообладателям. Проект не связан с производителем. Приложение берётся с прибора его владельца и собирается локально. Не включайте в публикацию дамп прибора, SnowApp, извлечённый английский каталог или изменённое приложение.

* Для XML используется [sax-js](https://github.com/isaacs/sax-js) 1.4.1 с [лицензиями ISC и MIT](news/vendor/LICENSE.sax-js). Сведения о происхождении и контрольные суммы есть в [манифесте](news/vendor/sax-provenance.json).
* Публичные корневые сертификаты Mozilla поставляются через [certifi](https://github.com/certifi/python-certifi) по [MPL 2.0](https://www.mozilla.org/MPL/2.0/). Файл cacert.pem передаётся на прибор без изменений.
* Сборка для Windows использует [Python](https://docs.python.org/3/license.html), [Tcl/Tk](https://www.tcl-lang.org/software/tcltk/license.html) и [PyInstaller](https://pyinstaller.org/en/stable/license.html). Тексты лицензий поставляются в сборке в каталоге notices.
* [Android SDK Platform Tools](https://developer.android.com/tools/releases/platform-tools) устанавливаются владельцем отдельно. В сборку не входят.
* Прогнозы и значки загружаются с [Яндекс Погоды](https://yandex.ru/dev/weather/doc/ru/) по ключу владельца. Тексты новостей поступают от соответствующих издателей. Их кэш в дистрибутив не входит.
* Спасибо автору [Liudon/qingping-cgs1](https://github.com/Liudon/qingping-cgs1) за описание работы с Qt-ресурсами прибора.

Владелец репозитория выбирает условия распространения собственного кода отдельно. Этот файл описывает происхождение зависимостей.
