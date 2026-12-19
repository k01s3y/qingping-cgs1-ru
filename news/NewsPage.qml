import QtQuick 2.0

// Plain-text reader. The companion service owns RSS/CVE retrieval and limits.
Item {
    id: page
    objectName: "cgs1NewsPage"
    width: 720
    height: 720
    property string endpoint: "http://127.0.0.1:8767/news"
    property bool isRU: qsTranslate("LanguagePage", "Language") === "Язык"
    property string channel: "general"
    property var cache: ({general: null, security: null})
    property var failures: ({general: false, security: false})
    property var payload: cache[channel] || ({})
    property var items: validItems()
    property int pageSize: 50
    property int historyLimit: 6000
    property int totalCount: typeof payload.total_count === "number" ? payload.total_count : items.length
    property int nextOffset: typeof payload.next_offset === "number" ? payload.next_offset : -1
    property bool canLoadMore: nextOffset >= 0 && items.length < historyLimit
    property var activeRequest: null
    property var selectedArticle: null
    property var itemRequest: null
    property var settingsRequest: null
    property var bannerRequest: null
    property var bannerStatus: ({})
    property string bannerChannel: "all"
    property string settingsPrevious: "all"
    property bool settingsError: false
    property bool itemError: false
    property bool itemUnavailable: false
    property bool settingsBusy: false
    property bool initialized: false
    property bool loading: false
    property bool connectionFailed: failures[channel] === true
    property string bodyFont: "Roboto, Helvetica Neue, Source Han Sans CN"
    property color ink: "#F4F7FC"
    property color muted: "#A3AFC1"
    property color accent: "#A9D0FA"

    function tr(ru, en) { return isRU ? ru : en; }
    function stringValue(value) { return typeof value === "string" ? value : ""; }
    function validItems() {
        return payload.ok === true && Array.isArray(payload.items) ? payload.items : [];
    }
    function cleanItems(source) {
        var result = [];
        for (var i = 0; i < source.length && result.length < pageSize; i++) {
            var item = source[i];
            if (item && typeof item === "object" && typeof item.id === "string" && item.id.length &&
                    typeof item.title === "string" && item.title.length) result.push(item);
        }
        return result;
    }
    function replaceHeadlines(source) {
        headlineModel.clear();
        for (var i = 0; i < source.length; i++) headlineModel.append({article: source[i]});
    }
    function historyText() {
        return tr("За 48 ч · ", "Last 48 h · ") + items.length + "/" + totalCount;
    }
    function historyEndText() {
        if (nextOffset >= 0 && items.length >= historyLimit)
            return tr("Показаны первые ", "Showing the first ") + historyLimit + tr(" заголовков.", " headlines.");
        if (payload.history_truncated === true)
            return tr("Часть истории недоступна. Новости хранятся 48 ч.", "Some history is unavailable. News are kept for 48 hours.");
        return tr("Храним новости 48 ч. История пополняется постепенно.", "News are kept for 48 hours. History fills over time.");
    }
    function pad(value) { return value < 10 ? "0" + value : "" + value; }
    function stamp(seconds) {
        if (typeof seconds !== "number" || !isFinite(seconds)) return "";
        var d = new Date(seconds * 1000);
        var now = new Date();
        var time = pad(d.getHours()) + ":" + pad(d.getMinutes());
        if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() &&
                d.getDate() === now.getDate()) return time;
        return pad(d.getDate()) + "." + pad(d.getMonth() + 1) + " " + time;
    }
    function sourceLabel(item) {
        if (!item) return "";
        var source = stringValue(item.source);
        return item.kind === "kev" ? "KEV · " + source : source;
    }
    function securityItem(item) { return !!(item && (item.kind === "cve" || item.kind === "kev")); }
    function severityColor(item) {
        var severity = item ? item.severity : "";
        if (severity === "critical") return "#873740";
        if (severity === "high") return "#81512E";
        if (severity === "medium") return "#65582F";
        if (severity === "low") return "#2E6553";
        return "#3A485B";
    }
    function severityText(item) {
        if (!item) return "";
        var label = tr("Без CVSS", "No CVSS");
        if (item.severity === "critical") label = tr("Критич.", "Critical");
        else if (item.severity === "high") label = tr("Высокая", "High");
        else if (item.severity === "medium") label = tr("Средняя", "Medium");
        else if (item.severity === "low") label = tr("Низкая", "Low");
        if (typeof item.cvss === "number" && isFinite(item.cvss)) label += " · " + item.cvss.toFixed(1);
        return label;
    }
    function articleText(item) {
        if (!item) return "";
        return stringValue(item.body) || stringValue(item.summary) || tr("Текст пока недоступен.", "Text is unavailable.");
    }
    function openArticle(item) {
        if (!item || typeof item !== "object") return;
        openItem(item.id, item.channel === "security" ? "security" : channel);
    }
    function apiPath(path) { return endpoint.slice(0, endpoint.lastIndexOf("/")) + path; }
    function openItem(id, mode) {
        if (typeof id !== "string" || !id.length || (mode !== "general" && mode !== "security")) return;
        channel = mode;
        itemError = false; itemUnavailable = false;
        if (itemRequest !== null) { itemRequest.onreadystatechange = function() {}; itemRequest.abort(); }
        var xhr = new XMLHttpRequest();
        itemRequest = xhr;
        xhr.onreadystatechange = function() {
            if (xhr.readyState !== XMLHttpRequest.DONE || itemRequest !== xhr) return;
            itemTimeout.stop();
            itemRequest = null;
            try {
                if (xhr.responseText.length > 1000000) throw new Error("Item unavailable");
                var data = JSON.parse(xhr.responseText);
                if (xhr.status === 404 || (data && (data.error_code === "not_found" || data.error_code === "expired")))
                    itemUnavailable = true;
                if (xhr.status !== 200 || !data || data.ok !== true || !data.item || data.item.id !== id)
                    throw new Error("Item unavailable");
                selectedArticle = data.item;
                reader.contentY = 0;
            } catch (error) { itemError = true; }
        };
        xhr.open("GET", apiPath("/item?id=" + encodeURIComponent(id)));
        itemTimeout.restart();
        xhr.send();
    }
    function bannerMode(value) { return value === "all" || value === "general" || value === "security" || value === "off"; }
    function bannerInfo() {
        var shown = bannerStatus.last_shown;
        if (shown && typeof shown.at === "number") {
            var d = new Date(shown.at * 1000);
            return tr("Последний показ: ", "Last shown: ") +
                    pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
        }
        return tr("Показов после запуска пока нет", "No banners shown since startup");
    }
    function refreshBannerStatus() {
        if (bannerRequest !== null) return;
        var xhr = new XMLHttpRequest(); bannerRequest = xhr;
        xhr.onreadystatechange = function() {
            if (xhr.readyState !== XMLHttpRequest.DONE || bannerRequest !== xhr) return;
            bannerTimeout.stop(); bannerRequest = null;
            try {
                if (xhr.responseText.length > 16384) throw new Error("Bad banner response");
                var data = JSON.parse(xhr.responseText);
                if (xhr.status !== 200 || data.ok !== true) throw new Error("Banner unavailable");
                bannerStatus = data;
            } catch (error) {}
        };
        xhr.open("GET", apiPath("/banner/status"));
        bannerTimeout.restart(); xhr.send();
    }
    function requestSettings(method, mode) {
        if (settingsRequest !== null || (method === "POST" && !bannerMode(mode))) return;
        var previous = bannerChannel;
        settingsPrevious = previous;
        if (method === "POST") bannerChannel = mode;
        var xhr = new XMLHttpRequest();
        settingsRequest = xhr;
        settingsBusy = true;
        xhr.onreadystatechange = function() {
            if (xhr.readyState !== XMLHttpRequest.DONE || settingsRequest !== xhr) return;
            settingsTimeout.stop(); settingsRequest = null; settingsBusy = false;
            try {
                if (xhr.status !== 200) throw new Error("Settings unavailable");
                var data = JSON.parse(xhr.responseText);
                if (!data || !bannerMode(data.banner_channel)) throw new Error("Settings unavailable");
                bannerChannel = data.banner_channel; settingsError = false;
            } catch (error) { bannerChannel = previous; settingsError = true; }
        };
        xhr.open(method, apiPath("/settings"));
        if (method === "POST") xhr.setRequestHeader("Content-Type", "application/json");
        settingsTimeout.restart();
        xhr.send(method === "POST" ? JSON.stringify({banner_channel: mode}) : "");
    }
    function setFailure(mode, failed) {
        var next = {general: failures.general, security: failures.security};
        next[mode] = failed;
        failures = next;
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
    function fetchNews(offset) {
        if (activeRequest !== null) return;
        offset = typeof offset === "number" ? offset : 0;
        if (offset < 0 || (offset > 0 && !canLoadMore)) return;
        var mode = channel;
        var oldItems = offset > 0 ? items : [];
        var xhr = new XMLHttpRequest();
        activeRequest = xhr;
        loading = true;
        xhr.onreadystatechange = function() {
            if (xhr.readyState !== XMLHttpRequest.DONE || activeRequest !== xhr) return;
            requestTimeout.stop();
            activeRequest = null;
            loading = false;
            if (xhr.status !== 200) { setFailure(mode, true); return; }
            try {
                if (xhr.responseText.length > 2000000) throw new Error("Response too large");
                var data = JSON.parse(xhr.responseText);
                if (!data || data.schema_version !== 1 || data.channel !== mode ||
                        typeof data.ok !== "boolean" || !Array.isArray(data.items) ||
                        typeof data.total_count !== "number" || !isFinite(data.total_count) || data.total_count < 0 ||
                        (data.next_offset !== null && (typeof data.next_offset !== "number" ||
                         !isFinite(data.next_offset) || data.next_offset <= offset || data.next_offset % 1 !== 0)))
                    throw new Error("Unsupported news response");
                var incoming = cleanItems(data.items);
                var combined = oldItems.slice(0);
                var added = [];
                var seen = {};
                for (var i = 0; i < combined.length; i++) seen["id:" + combined[i].id] = true;
                for (var j = 0; j < incoming.length && combined.length < historyLimit; j++) {
                    var item = incoming[j];
                    if (seen["id:" + item.id] === true) continue;
                    seen["id:" + item.id] = true; combined.push(item); added.push(item);
                }
                data.items = combined;
                var next = {general: cache.general, security: cache.security};
                next[mode] = data;
                cache = next;
                if (offset === 0) replaceHeadlines(combined);
                else for (var k = 0; k < added.length; k++) headlineModel.append({article: added[k]});
                setFailure(mode, false);
            } catch (error) { setFailure(mode, true); }
        };
        xhr.open("GET", endpoint + "?channel=" + mode + "&offset=" + offset + "&limit=" + pageSize);
        requestTimeout.start();
        xhr.send();
    }
    function loadMore() { if (canLoadMore) fetchNews(nextOffset); }
    function autoRefresh() {
        if (visible && selectedArticle === null && itemRequest === null && headlines.atYBeginning &&
                !headlines.moving && !loading) fetchNews(0);
        if (settingsError) requestSettings("GET", "");
    }
    function statusText() {
        if (itemError) return itemUnavailable ? tr("Новость уже недоступна", "Article no longer available") : tr("Новость недоступна", "Article unavailable");
        if (itemRequest !== null) return tr("Загрузка текста…", "Loading article…");
        if (settingsError) return tr("Проверьте настройку баннеров", "Check banner setting");
        if (connectionFailed) return tr("Нет связи", "Offline");
        if (loading && items.length === 0) return tr("Загрузка", "Loading");
        if (payload.stale === true && items.length > 0) return tr("Данные устарели", "Outdated data");
        return "";
    }
    // The native carousel calls this on every completed swipe.
    function restore() {}

    onChannelChanged: {
        selectedArticle = null;
        itemError = false; itemUnavailable = false;
        itemTimeout.stop();
        if (itemRequest !== null) { itemRequest.onreadystatechange = function() {}; itemRequest.abort(); itemRequest = null; }
        if (initialized) {
            stopRequest();
            replaceHeadlines(cache[channel] && cache[channel].ok === true ? cache[channel].items : []);
            headlines.positionViewAtBeginning();
            fetchNews(0);
        }
    }
    Component.onCompleted: { initialized = true; fetchNews(); requestSettings("GET", ""); refreshBannerStatus(); }
    Component.onDestruction: {
        stopRequest();
        if (itemRequest !== null) { itemRequest.onreadystatechange = function() {}; itemRequest.abort(); }
        if (settingsRequest !== null) { settingsRequest.onreadystatechange = function() {}; settingsRequest.abort(); }
        if (bannerRequest !== null) { bannerRequest.onreadystatechange = function() {}; bannerRequest.abort(); }
    }
    Timer { interval: 2000; repeat: true; running: page.visible && page.selectedArticle === null; onTriggered: page.refreshBannerStatus() }
    Timer {
        id: bannerTimeout; interval: 5000
        onTriggered: {
            if (page.bannerRequest !== null) { page.bannerRequest.onreadystatechange = function() {}; page.bannerRequest.abort(); page.bannerRequest = null; }
        }
    }
    Timer {
        objectName: "newsRefreshTimer"
        interval: page.channel === "security" ? 1800000 : 60000
        repeat: true
        running: page.visible
        onTriggered: page.autoRefresh()
    }
    Timer {
        id: requestTimeout
        interval: 10000
        onTriggered: { page.stopRequest(); page.setFailure(page.channel, true); }
    }
    Timer {
        id: itemTimeout; interval: 10000
        onTriggered: {
            if (page.itemRequest !== null) { page.itemRequest.onreadystatechange = function() {}; page.itemRequest.abort(); }
            page.itemRequest = null; page.itemError = true;
        }
    }
    Timer {
        id: settingsTimeout; interval: 8000
        onTriggered: {
            if (page.settingsRequest !== null) { page.settingsRequest.onreadystatechange = function() {}; page.settingsRequest.abort(); }
            page.settingsRequest = null; page.settingsBusy = false;
            page.bannerChannel = page.settingsPrevious; page.settingsError = true;
        }
    }

    ListModel { id: headlineModel }

    Rectangle { x: 8; y: 98; width: parent.width - 16; height: 616; radius: 28; color: "#182331" }

    Item {
        anchors.fill: parent
        visible: page.selectedArticle === null
        Row {
            x: 28; y: 110; spacing: 12
            Repeater {
                model: 2
                Rectangle {
                    property string mode: index === 0 ? "general" : "security"
                    width: 326; height: 48; radius: 13
                    color: page.channel === mode ? "#344C67" : "#213143"
                    Text {
                        anchors.centerIn: parent
                        text: index === 0 ? page.tr("Новости", "News") : page.tr("ИБ", "Security")
                        textFormat: Text.PlainText
                        font.family: page.bodyFont
                        font.pixelSize: 27
                        color: page.channel === parent.mode ? page.ink : page.muted
                    }
                    MouseArea { anchors.fill: parent; onClicked: page.channel = parent.mode }
                }
            }
        }
        Text {
            x: 32; y: 168; width: parent.width - 64; height: 25
            text: (page.channel === "security" ? page.tr("Последние CVE и KEV · ", "Latest CVEs and KEV · ") :
                                                     page.tr("Ленты RSS · ", "RSS headlines · ")) + page.historyText()
            elide: Text.ElideRight
            textFormat: Text.PlainText
            font.family: page.bodyFont
            font.pixelSize: 19
            color: page.muted
        }
        ListView {
            id: headlines
            objectName: "headlines"
            x: 28; y: 198; width: parent.width - 56; height: 398
            clip: true
            spacing: 8
            model: headlineModel
            flickableDirection: Flickable.VerticalFlick
            boundsBehavior: Flickable.StopAtBounds
            pressDelay: 100
            footer: Item {
                width: headlines.width
                height: page.items.length === 0 ? 0 : page.canLoadMore ? 68 : 88
                Rectangle {
                    x: 0; y: 8; width: parent.width; height: 52; radius: 13
                    visible: page.canLoadMore
                    color: "#344C67"
                    Text {
                        anchors.centerIn: parent
                        text: page.loading ? page.tr("Загрузка…", "Loading…") : page.tr("Ещё", "Load more")
                        textFormat: Text.PlainText
                        font.family: page.bodyFont
                        font.pixelSize: 25
                        color: page.ink
                    }
                    MouseArea { anchors.fill: parent; enabled: !page.loading; onClicked: page.loadMore() }
                }
                Text {
                    x: 12; y: 12; width: parent.width - 24; height: 70
                    visible: page.items.length > 0 && !page.canLoadMore
                    text: page.historyEndText()
                    textFormat: Text.PlainText
                    font.family: page.bodyFont
                    font.pixelSize: 19
                    color: page.muted
                    wrapMode: Text.WordWrap
                    horizontalAlignment: Text.AlignHCenter
                    verticalAlignment: Text.AlignVCenter
                }
            }
            delegate: Rectangle {
                id: card
                property var article: model.article
                property bool security: page.securityItem(article)
                property bool exploited: security && article.exploited === true
                width: headlines.width; height: 102; radius: 15
                color: articleMouse.pressed ? "#344C67" : "#213143"
                Text {
                    x: 16; y: 8; width: parent.width - 32; height: 61
                    text: page.stringValue(card.article.title)
                    textFormat: Text.PlainText
                    font.family: page.bodyFont
                    font.pixelSize: 25
                    color: page.ink
                    wrapMode: Text.WordWrap
                    maximumLineCount: 2
                    elide: Text.ElideRight
                }
                Rectangle {
                    x: 16; y: 74; width: 134; height: 23; radius: 6
                    visible: card.security
                    color: page.severityColor(card.article)
                    Text {
                        anchors.centerIn: parent
                        text: page.severityText(card.article)
                        textFormat: Text.PlainText
                        font.family: page.bodyFont
                        font.pixelSize: 16
                        color: page.ink
                    }
                }
                Rectangle {
                    x: 158; y: 74; width: 148; height: 23; radius: 6
                    visible: card.exploited
                    color: "#604C29"
                    Text {
                        anchors.centerIn: parent
                        text: page.tr("Эксплуатируется", "Known exploited")
                        textFormat: Text.PlainText
                        font.family: page.bodyFont
                        font.pixelSize: 16
                        color: "#FFE1A2"
                    }
                }
                Text {
                    x: card.exploited ? 318 : card.security ? 162 : 16
                    y: 75; width: parent.width - x - 116; height: 23
                    text: page.sourceLabel(card.article)
                    textFormat: Text.PlainText
                    font.family: page.bodyFont
                    font.pixelSize: 17
                    color: page.muted
                    elide: Text.ElideRight
                }
                Text {
                    x: parent.width - 110; y: 75; width: 94; height: 23
                    text: page.stamp(card.article.published_at)
                    textFormat: Text.PlainText
                    font.family: page.bodyFont
                    font.pixelSize: 16
                    color: page.muted
                    horizontalAlignment: Text.AlignRight
                }
                MouseArea {
                    id: articleMouse
                    anchors.fill: parent
                    preventStealing: false
                    onClicked: page.openArticle(card.article)
                }
            }
        }
        Text {
            x: 52; y: 280; width: parent.width - 104; height: 150
            visible: page.items.length === 0
            text: page.loading || page.payload.error_code === "warming_up" ?
                      page.tr("Загружаем заголовки…", "Loading headlines…") :
                      (page.payload.sources && page.payload.sources.length === 0) ?
                      page.tr("Для этой темы нет источников", "No sources selected for this topic") :
                      page.tr("Заголовков пока нет. Попробуем снова автоматически.", "No headlines yet. We will retry automatically.")
            textFormat: Text.PlainText
            font.family: page.bodyFont
            font.pixelSize: 27
            color: page.muted
            wrapMode: Text.WordWrap
            horizontalAlignment: Text.AlignHCenter
            verticalAlignment: Text.AlignVCenter
        }
        Text {
            x: 28; y: 606; width: 664; height: 28
            text: page.bannerInfo()
            textFormat: Text.PlainText
            font.family: page.bodyFont; font.pixelSize: 20; color: page.muted
            elide: Text.ElideRight
        }
        Row {
            x: 28; y: 642; spacing: 8
            Text {
                width: 94; height: 40
                text: page.tr("Баннеры:", "Banners:")
                textFormat: Text.PlainText
                font.family: page.bodyFont
                font.pixelSize: 20
                color: page.muted
                verticalAlignment: Text.AlignVCenter
            }
            Repeater {
                model: 4
                Rectangle {
                    property string mode: index === 0 ? "all" : index === 1 ? "general" : index === 2 ? "security" : "off"
                    width: 134; height: 40; radius: 9
                    color: page.bannerChannel === mode ? "#344C67" : "#213143"
                    opacity: page.settingsBusy ? 0.6 : 1
                    Text {
                        anchors.centerIn: parent
                        text: index === 0 ? page.tr("Все", "All") : index === 1 ? page.tr("Новости", "News") : index === 2 ? page.tr("ИБ", "Security") : page.tr("Выкл", "Off")
                        textFormat: Text.PlainText
                        font.family: page.bodyFont
                        font.pixelSize: 20
                        color: page.ink
                    }
                    MouseArea {
                        objectName: "bannerMode_" + parent.mode
                        anchors.fill: parent
                        enabled: !page.settingsBusy
                        onClicked: page.requestSettings("POST", parent.mode)
                    }
                }
            }
        }
        Text {
            x: 28; y: 690; width: 350; height: 22
            text: typeof page.payload.updated_at === "number" ? page.tr("Обновлено ", "Updated ") + page.stamp(page.payload.updated_at) : ""
            textFormat: Text.PlainText
            font.family: page.bodyFont
            font.pixelSize: 16
            color: page.muted
        }
        Text {
            x: 378; y: 690; width: 314; height: 22
            text: page.statusText()
            textFormat: Text.PlainText
            font.family: page.bodyFont
            font.pixelSize: 16
            color: "#F3CB84"
            horizontalAlignment: Text.AlignRight
        }
    }

    Item {
        anchors.fill: parent
        visible: page.selectedArticle !== null
        Rectangle {
            x: 28; y: 110; width: 150; height: 48; radius: 13
            color: "#344C67"
            Text {
                anchors.centerIn: parent
                text: page.tr("< Назад", "< Back")
                textFormat: Text.PlainText
                font.family: page.bodyFont
                font.pixelSize: 25
                color: page.ink
            }
            MouseArea { anchors.fill: parent; onClicked: page.selectedArticle = null }
        }
        Text {
            x: 196; y: 123; width: 496; height: 27
            text: page.sourceLabel(page.selectedArticle)
            textFormat: Text.PlainText
            font.family: page.bodyFont
            font.pixelSize: 21
            color: page.muted
            elide: Text.ElideRight
            horizontalAlignment: Text.AlignRight
        }
        Flickable {
            id: reader
            x: 28; y: 176; width: parent.width - 56; height: 522
            clip: true
            contentWidth: width
            contentHeight: articleColumn.height + 20
            flickableDirection: Flickable.VerticalFlick
            boundsBehavior: Flickable.StopAtBounds
            Column {
                id: articleColumn
                width: reader.width
                spacing: 16
                Text {
                    width: parent.width
                    text: page.selectedArticle ? page.stringValue(page.selectedArticle.title) : ""
                    textFormat: Text.PlainText
                    font.family: page.bodyFont
                    font.pixelSize: 30
                    font.weight: Font.Medium
                    color: page.ink
                    wrapMode: Text.WordWrap
                }
                Row {
                    spacing: 10
                    visible: page.securityItem(page.selectedArticle)
                    Rectangle {
                        width: 180; height: 30; radius: 7
                        color: page.severityColor(page.selectedArticle)
                        Text {
                            anchors.centerIn: parent
                            text: page.severityText(page.selectedArticle)
                            textFormat: Text.PlainText
                            font.family: page.bodyFont
                            font.pixelSize: 20
                            color: page.ink
                        }
                    }
                    Rectangle {
                        width: 222; height: 30; radius: 7
                        visible: page.selectedArticle !== null && page.selectedArticle.exploited === true
                        color: "#604C29"
                        Text {
                            anchors.centerIn: parent
                            text: page.tr("Эксплуатируется", "Known exploited")
                            textFormat: Text.PlainText
                            font.family: page.bodyFont
                            font.pixelSize: 20
                            color: "#FFE1A2"
                        }
                    }
                }
                Text {
                    width: parent.width
                    text: page.selectedArticle ? page.stamp(page.selectedArticle.published_at) : ""
                    textFormat: Text.PlainText
                    font.family: page.bodyFont
                    font.pixelSize: 19
                    color: page.muted
                }
                Rectangle {
                    width: 150; height: 30; radius: 7
                    visible: page.selectedArticle !== null && page.selectedArticle.text_kind !== "full"
                    color: "#344C67"
                    Text {
                        anchors.centerIn: parent
                        text: page.tr("Анонс", "Summary")
                        textFormat: Text.PlainText
                        font.family: page.bodyFont
                        font.pixelSize: 21
                        color: page.accent
                    }
                }
                Text {
                    width: parent.width
                    text: page.articleText(page.selectedArticle)
                    textFormat: Text.PlainText
                    font.family: page.bodyFont
                    font.pixelSize: 27
                    color: page.ink
                    wrapMode: Text.WordWrap
                    lineHeight: 1.18
                }
                Text {
                    width: parent.width
                    text: page.selectedArticle ? page.stringValue(page.selectedArticle.url) : ""
                    textFormat: Text.PlainText
                    font.family: page.bodyFont
                    font.pixelSize: 17
                    color: page.accent
                    wrapMode: Text.WrapAnywhere
                }
            }
        }
    }
}
