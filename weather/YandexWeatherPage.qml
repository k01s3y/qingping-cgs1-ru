import QtQuick 2.0

// Qt 5.9 / CGS1. No remote API credentials or provider requests belong here.
Item {
    id: page
    width: 720
    height: 720

    property string endpoint: "http://127.0.0.1:8766/weather"
    property bool isRU: qsTranslate("LanguagePage", "Language") === "Язык"
    property var payload: ({})
    property var activeRequest: null
    property bool initialized: false
    property bool connectionFailed: false
    property bool loading: false
    property int selectedDay: 0
    property int hourPage: 0
    property double clockMinute: -1
    property double currentHour: 0
    property string todayKey: ""
    property string tomorrowKey: ""
    property string clockText: "--:--"
    property string dateText: ""
    property bool hasWeather: payload.ok === true && payload.current !== null &&
                              typeof payload.current === "object"
    property var current: hasWeather ? payload.current : ({})
    property var hours: filteredHours()
    property bool oldData: hasWeather && (payload.stale === true || connectionFailed)
    property string bodyFont: "Roboto, Helvetica Neue, Source Han Sans CN"
    property color ink: "#F4F7FC"
    property color muted: "#A3AFC1"
    property color accent: "#91C6FF"

    function localized(ru, en) { return isRU ? ru : en; }
    function finiteNumber(value) {
        return typeof value === "number" && isFinite(value);
    }
    function pad(value) { return value < 10 ? "0" + value : "" + value; }
    function offsetSeconds() {
        var loc = payload.location;
        return loc && finiteNumber(loc.utc_offset_seconds) ? loc.utc_offset_seconds : -new Date().getTimezoneOffset() * 60;
    }
    function shiftedDate(seconds) {
        return new Date((seconds + offsetSeconds()) * 1000);
    }
    function dayKey(seconds) {
        var d = shiftedDate(seconds);
        return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate());
    }
    function timeLabel(seconds) {
        if (!finiteNumber(seconds)) return "--:--";
        var d = shiftedDate(seconds);
        return pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes());
    }
    function refreshClock(force) {
        var minute = Math.floor(Date.now() / 60000);
        if (!force && minute === clockMinute) return;
        clockMinute = minute;
        currentHour = Math.floor(minute / 60) * 3600;
        var seconds = minute * 60;
        var d = shiftedDate(seconds);
        clockText = pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes());
        todayKey = dayKey(seconds);
        tomorrowKey = dayKey(seconds + 86400);
        // Construct the target calendar day locally, avoiding a second timezone shift.
        var calendarDay = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12);
        dateText = calendarDay.toLocaleDateString(Qt.locale(isRU ? "ru_RU" : "en_US"),
                                                   isRU ? "ddd, d MMMM" : "ddd, MMM d");
    }
    function temperature(value) {
        return finiteNumber(value) ? Math.round(value) + "°" : "--";
    }
    function windText(value) {
        if (!finiteNumber(value)) return "--";
        var number = Math.round(value * 10) / 10;
        return (isRU ? ("" + number).replace(".", ",") : "" + number) +
               localized(" м/с", " m/s");
    }
    function cityText() {
        var loc = payload.location;
        if (!loc) return localized("Погода", "Weather");
        return (isRU ? loc.name_ru : loc.name_en) || loc.name_en || loc.name_ru ||
               localized("Погода", "Weather");
    }
    function conditionText() {
        if (!hasWeather) return localized("Погода пока недоступна", "Weather unavailable");
        return (isRU ? current.condition_ru : current.condition_en) ||
               current.condition_en || current.condition_ru || "";
    }
    function localIcon(value) {
        // Images may only come from the companion service, never an external API.
        return typeof value === "string" &&
               /^http:\/\/127\.0\.0\.1:8766\/icons\/[a-zA-Z0-9_-]+\.png$/.test(value) ? value : "";
    }
    function filteredHours() {
        var result = [];
        if (!hasWeather || !Array.isArray(payload.hourly)) return result;
        var key = selectedDay === 0 ? todayKey : tomorrowKey;
        for (var i = 0; i < payload.hourly.length; i++) {
            var row = payload.hourly[i];
            if (row && finiteNumber(row.time) && dayKey(row.time) === key &&
                    (selectedDay !== 0 || row.time >= currentHour)) result.push(row);
        }
        result.sort(function(a, b) { return a.time - b.time; });
        return result;
    }
    function setupText() {
        if (payload.error_code === "setup_key")
            return localized("Введите ключ Яндекс Погоды в установщике на компьютере", "Enter your Yandex Weather key in the desktop installer");
        if (payload.error_code === "setup_location")
            return localized("Укажите город, координаты и часовой пояс в установщике", "Set the city, coordinates and UTC offset in the installer");
        if (payload.error_code === "setup_ca")
            return localized("Обновите установку с сертификатами HTTPS", "Update the installation and HTTPS certificates");
        if (payload.error_code === "waiting_slot" && finiteNumber(payload.next_attempt_at))
            return localized("Следующий запрос в ", "Next update at ") + timeLabel(payload.next_attempt_at);
        if (payload.error_code === "auth")
            return localized("Проверьте ключ Яндекс Погоды в установщике", "Check your Yandex Weather key in the installer");
        if (payload.error_code === "network" || connectionFailed)
            return localized("Проверьте подключение к интернету и время на приборе", "Check the internet connection and device time");
        if (payload.error_code === "budget" || payload.error_code === "rate_limit")
            return localized("Достигнут лимит запросов или недоступен счётчик", "Request limit reached or counter unavailable");
        return localized("Ждём свежий прогноз", "Waiting for a fresh forecast");
    }
    function statusText() {
        if (connectionFailed) return localized("Нет связи", "Offline");
        if (!hasWeather && (payload.error_code === "setup_key" || payload.error_code === "setup_location"))
            return localized("Требуется настройка", "Setup required");
        if (!hasWeather && payload.error_code === "waiting_slot") return "";
        if (!hasWeather) return loading || payload.error_code === "warming_up" ?
                    localized("Загрузка погоды", "Loading weather") :
                    localized("Нет данных", "No weather data");
        return oldData ? localized("Данные устарели", "Outdated data") : "";
    }
    function updatedText() {
        if (!hasWeather || !finiteNumber(payload.updated_at)) return "";
        var stamp = timeLabel(payload.updated_at);
        if (dayKey(payload.updated_at) !== todayKey) {
            var d = shiftedDate(payload.updated_at);
            var day = pad(d.getUTCDate()), month = pad(d.getUTCMonth() + 1), year = d.getUTCFullYear();
            stamp = (isRU ? day + "." + month + "." + year : year + "-" + month + "-" + day) + " " + stamp;
        }
        return localized("Обновлено ", "Updated ") + stamp;
    }
    function fetchWeather() {
        if (activeRequest !== null) return;
        var xhr = new XMLHttpRequest();
        activeRequest = xhr;
        loading = true;
        xhr.onreadystatechange = function() {
            if (xhr.readyState !== XMLHttpRequest.DONE || activeRequest !== xhr) return;
            requestTimeout.stop();
            activeRequest = null;
            loading = false;
            if (xhr.status !== 200) {
                connectionFailed = true;
                return;
            }
            try {
                var data = JSON.parse(xhr.responseText);
                if (!data || data.schema_version !== 1 || typeof data.ok !== "boolean" ||
                    (data.ok && (!data.current || typeof data.current !== "object")))
                    throw new Error("Unsupported weather response");
                payload = data;
                connectionFailed = false;
                refreshClock(true);
            } catch (error) {
                connectionFailed = true;
            }
        };
        xhr.open("GET", endpoint);
        requestTimeout.start();
        xhr.send();
    }
    function stopRequest() {
        requestTimeout.stop();
        var xhr = activeRequest;
        activeRequest = null;
        loading = false;
        if (xhr !== null) {
            xhr.onreadystatechange = function() {};
            xhr.abort();
        }
    }
    // MainPage invokes restore after every swipe. It must not restart networking.
    function restore() { refreshClock(false); }

    onSelectedDayChanged: hourPage = 0
    onHoursChanged: {
        var lastPage = Math.max(0, Math.ceil(hours.length / 6) - 1);
        if (hourPage > lastPage) hourPage = lastPage;
    }
    onIsRUChanged: if (initialized) refreshClock(true)
    Component.onCompleted: {
        initialized = true;
        refreshClock(true);
        fetchWeather();
    }
    Component.onDestruction: stopRequest()

    Timer {
        interval: 1000
        running: page.visible
        repeat: true
        onTriggered: page.refreshClock(false)
    }
    Timer {
        interval: 60000
        running: page.visible
        repeat: true
        onTriggered: page.fetchWeather()
    }
    Timer {
        id: requestTimeout
        interval: 10000
        onTriggered: {
            page.stopRequest();
            page.connectionFailed = true;
        }
    }

    // The native header and page indicator occupy the first 90 pixels.
    Rectangle {
        x: 8; y: 98; width: parent.width - 16; height: 551
        radius: 28
        color: "#182331"
    }

    Text {
        x: 28; y: 115; width: 480; height: 38
        text: page.cityText()
        textFormat: Text.PlainText
        color: page.ink
        font.family: page.bodyFont
        font.pixelSize: 30
        font.weight: Font.Medium
        elide: Text.ElideRight
    }
    Text {
        x: 28; y: 157; width: 480; height: 30
        text: page.dateText
        color: page.muted
        font.family: page.bodyFont
        font.pixelSize: 24
        elide: Text.ElideRight
    }
    Text {
        x: 520; y: 112; width: 172; height: 58
        text: page.clockText
        color: page.ink
        font.family: page.bodyFont
        font.pixelSize: 48
        horizontalAlignment: Text.AlignRight
    }

    Item {
        anchors.fill: parent
        visible: !page.hasWeather

        Text {
            x: 40; y: 284; width: parent.width - 80; height: 54
            text: page.localized("Яндекс Погода", "Yandex Weather")
            color: page.ink
            font.family: page.bodyFont
            font.weight: Font.Medium
            font.pixelSize: 41
            horizontalAlignment: Text.AlignHCenter
        }
        Rectangle {
            x: (parent.width - width) / 2; y: 363; width: 90; height: 4; radius: 2
            color: page.accent
        }
        Text {
            x: 66; y: 395; width: parent.width - 132; height: 148
            text: page.setupText()
            color: page.muted
            font.family: page.bodyFont
            font.pixelSize: 29
            horizontalAlignment: Text.AlignHCenter
            wrapMode: Text.WordWrap
        }
    }

    Item {
        anchors.fill: parent
        visible: page.hasWeather

        Text {
            x: 28; y: 191; width: 330; height: 141
            text: page.temperature(page.current.temp_c)
            color: page.ink
            font.family: page.bodyFont
            font.pixelSize: 120
            font.weight: Font.Light
        }
        Text {
            x: 32; y: 336; width: 335; height: 32
            text: page.localized("Ощущается как ", "Feels like ") + page.temperature(page.current.feels_like_c)
            color: page.muted
            font.family: page.bodyFont
            font.pixelSize: 26
            elide: Text.ElideRight
        }
        Text {
            x: 32; y: 373; width: 335; height: 32
            text: page.localized("Ветер ", "Wind ") + page.windText(page.current.wind_ms)
            color: page.muted
            font.family: page.bodyFont
            font.pixelSize: 26
            elide: Text.ElideRight
        }
        Image {
            id: currentIcon
            property string baseSource: page.localIcon(page.current.icon_url)
            property int retryCount: 0
            x: 454; y: 187; width: 156; height: 156
            source: baseSource ? baseSource + "?retry=" + retryCount : ""
            onBaseSourceChanged: retryCount = 0
            sourceSize.width: 156
            sourceSize.height: 156
            asynchronous: true
            cache: true
            fillMode: Image.PreserveAspectFit
            Timer {
                interval: 35000
                repeat: true
                running: currentIcon.visible && currentIcon.status === Image.Error
                onTriggered: currentIcon.retryCount++
            }
        }
        Text {
            x: 372; y: 346; width: 320; height: 64
            text: page.conditionText()
            color: page.ink
            font.family: page.bodyFont
            font.pixelSize: 26
            horizontalAlignment: Text.AlignHCenter
            verticalAlignment: Text.AlignVCenter
            wrapMode: Text.WordWrap
            maximumLineCount: 2
            elide: Text.ElideRight
        }

        Rectangle { x: 28; y: 417; width: parent.width - 56; height: 1; color: "#314052" }

        Row {
            x: 28; y: 432; spacing: 10
            Repeater {
                model: 2
                Rectangle {
                    width: 160; height: 44; radius: 12
                    color: page.selectedDay === index ? "#344C67" : "transparent"
                    Text {
                        anchors.centerIn: parent
                        text: index === 0 ? page.localized("Сегодня", "Today") : page.localized("Завтра", "Tomorrow")
                        color: page.selectedDay === index ? page.ink : page.muted
                        font.family: page.bodyFont
                        font.pixelSize: 25
                    }
                    MouseArea {
                        anchors.fill: parent
                        onClicked: page.selectedDay = index
                    }
                }
            }
        }
        Text {
            x: 418; y: 443; width: 149; height: 26
            text: page.localized("По часам", "Hourly")
            color: page.muted
            font.family: page.bodyFont
            font.pixelSize: 21
            horizontalAlignment: Text.AlignRight
        }
        Row {
            x: 583; y: 430; spacing: 5
            Repeater {
                model: 2
                Rectangle {
                    property bool available: index === 0 ? page.hourPage > 0 : (page.hourPage + 1) * 6 < page.hours.length
                    width: 52; height: 48; radius: 12
                    color: available ? "#25374B" : "transparent"
                    Text {
                        anchors.centerIn: parent
                        text: index === 0 ? "<" : ">"
                        color: parent.available ? page.ink : "#536173"
                        font.family: page.bodyFont
                        font.pixelSize: 27
                    }
                    MouseArea {
                        anchors.fill: parent
                        enabled: parent.available
                        onClicked: page.hourPage += index === 0 ? -1 : 1
                    }
                }
            }
        }

        Row {
            x: 28; y: 488; spacing: 8
            visible: page.hours.length > 0
            Repeater {
                model: 6
                Rectangle {
                    property var forecast: page.hours[page.hourPage * 6 + index] || null
                    width: 104; height: 154; radius: 16
                    color: "#213143"
                    visible: forecast !== null
                    Text {
                        y: 8; width: parent.width; height: 29
                        text: parent.forecast ? page.timeLabel(parent.forecast.time) : ""
                        color: page.muted
                        font.family: page.bodyFont
                        font.pixelSize: 24
                        horizontalAlignment: Text.AlignHCenter
                    }
                    Image {
                        id: forecastIcon
                        property string baseSource: parent.forecast ? page.localIcon(parent.forecast.icon_url) : ""
                        property int retryCount: 0
                        x: 18; y: 40; width: 68; height: 68
                        source: baseSource ? baseSource + "?retry=" + retryCount : ""
                        onBaseSourceChanged: retryCount = 0
                        sourceSize.width: 68
                        sourceSize.height: 68
                        asynchronous: true
                        cache: true
                        fillMode: Image.PreserveAspectFit
                        Timer {
                            interval: 35000
                            repeat: true
                            running: forecastIcon.visible && forecastIcon.status === Image.Error
                            onTriggered: forecastIcon.retryCount++
                        }
                    }
                    Text {
                        y: 40; width: parent.width; height: 68
                        visible: forecastIcon.status === Image.Error || forecastIcon.status === Image.Null
                        text: parent.forecast ? (page.isRU ? parent.forecast.short_ru : parent.forecast.short_en) || "—" : ""
                        textFormat: Text.PlainText
                        color: page.muted
                        font.family: page.bodyFont
                        font.pixelSize: 17
                        horizontalAlignment: Text.AlignHCenter
                        verticalAlignment: Text.AlignVCenter
                        wrapMode: Text.WordWrap
                    }
                    Text {
                        y: 112; width: parent.width; height: 39
                        text: parent.forecast ? page.temperature(parent.forecast.temp_c) : ""
                        color: page.ink
                        font.family: page.bodyFont
                        font.pixelSize: 36
                        horizontalAlignment: Text.AlignHCenter
                    }
                }
            }
        }
        Text {
            x: 32; y: 520; width: 656; height: 90
            visible: page.hours.length === 0
            text: page.localized("Почасовой прогноз пока недоступен", "Hourly forecast is unavailable")
            color: page.muted
            font.family: page.bodyFont
            font.pixelSize: 26
            horizontalAlignment: Text.AlignHCenter
            verticalAlignment: Text.AlignVCenter
            wrapMode: Text.WordWrap
        }
    }

    Text {
        x: 18; y: 655; width: 341; height: 25
        text: page.updatedText()
        color: page.muted
        font.family: page.bodyFont
        font.pixelSize: 18
        elide: Text.ElideRight
    }
    Text {
        x: 360; y: 655; width: 342; height: 25
        text: page.statusText()
        color: page.connectionFailed || page.oldData ? "#F3CB84" : page.muted
        font.family: page.bodyFont
        font.pixelSize: 18
        horizontalAlignment: Text.AlignRight
        elide: Text.ElideRight
    }
    Text {
        x: 18; y: 686; width: parent.width - 36; height: 23
        text: page.localized("Данные предоставлены сервисом Яндекс Погода", "Weather data provided by Yandex Weather")
        color: "#8C99AD"
        font.family: page.bodyFont
        font.pixelSize: 17
        horizontalAlignment: Text.AlignHCenter
        elide: Text.ElideRight
    }
}
