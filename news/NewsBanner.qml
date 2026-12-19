import QtQuick 2.0

Item {
    id: banner
    width: 720
    height: 110
    property string endpoint: "http://127.0.0.1:8767/banner"
    property bool isRU: qsTranslate("LanguagePage", "Language") === "Язык"
    property var item: null
    property var request: null
    property var ackRequest: null
    property bool testBanner: false
    property string seenSeq: ""
    property var carousel: null
    property string pendingId: ""
    property string pendingChannel: ""
    property bool pointerDown: false
    property bool gestureDismissed: false
    property real pressX: 0
    property real pressY: 0
    signal openNews(string id, string channel)
    visible: item !== null || pointerDown

    // MainPage supplies its existing carousel/model; pending delivery stays here
    // to keep the immutable-size native QRC edit small.
    function openInCarousel(id, channel, view, model) {
        pendingId = id; pendingChannel = channel; carousel = view;
        for (var i = 0; i < model.count; i++) {
            if (model.get(i).name === "newsView") {
                // Native MainPage places currentItem one page left of the screen.
                // Its indicator also uses (currentIndex + 1) % count.
                view.currentIndex = (i - 1 + model.count) % model.count;
                deliverPending(); return;
            }
        }
    }
    function deliverPending() {
        if (!pendingId || !carousel) return;
        // currentItem is the preceding page. Locate the news delegate itself;
        // MainPage calls again when its asynchronous Loader becomes ready.
        var delegates = carousel.children || [];
        for (var i = 0; i < delegates.length; i++) {
            var page = delegates[i].item;
            if (page && page.objectName === "cgs1NewsPage" && typeof page.openItem === "function") {
                var id = pendingId, mode = pendingChannel;
                pendingId = ""; pendingChannel = "";
                page.openItem(id, mode); return;
            }
        }
    }
    function stopRequest() {
        timeout.stop();
        var xhr = request; request = null;
        if (xhr !== null) { xhr.onreadystatechange = function() {}; xhr.abort(); }
    }
    function poll() {
        if (request !== null || item !== null || pointerDown || (parent && !parent.visible)) return;
        var xhr = new XMLHttpRequest(); request = xhr;
        xhr.onreadystatechange = function() {
            if (xhr.readyState !== XMLHttpRequest.DONE || request !== xhr) return;
            timeout.stop(); request = null;
            try {
                if (xhr.status !== 200 || xhr.responseText.length > 1000000) return;
                var data = JSON.parse(xhr.responseText);
                if (!data || data.ok !== true || !data.item || typeof data.item.id !== "string" ||
                        typeof data.item.title !== "string" ||
                        (data.item.channel !== "general" && data.item.channel !== "security")) return;
                var seq = String(data.seq);
                if (seq === seenSeq) return;
                seenSeq = seq; testBanner = data.test === true; item = data.item;
                dismissal.interval = testBanner ? 6000 : 3000;
                dismissal.restart(); acknowledge.restart();
            } catch (error) {}
        };
        xhr.open("GET", endpoint); timeout.start(); xhr.send();
    }
    function acknowledgeShown() {
        if (item === null || !visible || ackRequest !== null) return;
        var xhr = new XMLHttpRequest(); ackRequest = xhr;
        xhr.onreadystatechange = function() {
            if (xhr.readyState === XMLHttpRequest.DONE && ackRequest === xhr) { ackTimeout.stop(); ackRequest = null; }
        };
        xhr.open("POST", endpoint + "/ack");
        xhr.setRequestHeader("Content-Type", "application/json");
        ackTimeout.restart(); xhr.send(JSON.stringify({seq: Number(seenSeq)}));
    }
    function stopAck() {
        ackTimeout.stop();
        if (ackRequest !== null) { ackRequest.onreadystatechange = function() {}; ackRequest.abort(); ackRequest = null; }
    }
    function activateBanner() {
        var article = item;
        acknowledgeShown();
        item = null; dismissal.stop();
        if (article) openNews(article.id, article.channel);
    }
    function dismissBanner() { item = null; dismissal.stop(); }
    function beginGesture(x, y) {
        pointerDown = true; gestureDismissed = false; pressX = x; pressY = y;
        acknowledgeShown(); dismissal.stop();
    }
    function moveGesture(x, y) {
        if (pointerDown && !gestureDismissed && Math.max(Math.abs(x - pressX), Math.abs(y - pressY)) >= 28) {
            gestureDismissed = true; dismissBanner();
        }
    }
    function endGesture(x, y) {
        moveGesture(x, y);
        var tapped = pointerDown && !gestureDismissed && item !== null;
        pointerDown = false;
        if (tapped) activateBanner();
    }
    Component.onCompleted: poll()
    Component.onDestruction: { stopRequest(); stopAck(); }
    Timer { interval: 5000; repeat: true; running: true; onTriggered: banner.poll() }
    Timer { id: timeout; interval: 4000; onTriggered: banner.stopRequest() }
    Timer { id: dismissal; interval: 3000; onTriggered: banner.dismissBanner() }
    Timer { id: acknowledge; interval: 50; onTriggered: banner.acknowledgeShown() }
    Timer { id: ackTimeout; interval: 4000; onTriggered: banner.stopAck() }
    Rectangle {
        x: 8; width: parent.width - 16; height: 110; radius: 16
        opacity: banner.item !== null ? 1 : 0
        color: "#29415B"
        border.width: 1
        border.color: "#5D7C9C"
        Text {
            x: 18; y: 9; width: parent.width - 36; height: 23
            text: banner.item ? (banner.testBanner ? (banner.isRU ? "Тест · " : "Test · ") : "") + (banner.item.channel === "security" ? (banner.isRU ? "ИБ" : "Security") :
                                 (banner.isRU ? "Новости" : "News")) + " · " + (banner.item.source || "") : ""
            textFormat: Text.PlainText
            color: "#BCD4ED"
            font.family: "Roboto, Helvetica Neue, Source Han Sans CN"
            font.pixelSize: 18
            elide: Text.ElideRight
        }
        Text {
            x: 18; y: 34; width: parent.width - 36; height: 65
            text: banner.item ? banner.item.title : ""
            textFormat: Text.PlainText
            color: "#F4F7FC"
            font.family: "Roboto, Helvetica Neue, Source Han Sans CN"
            font.pixelSize: 26
            wrapMode: Text.WordWrap
            maximumLineCount: 2
            elide: Text.ElideRight
        }
        MouseArea {
            objectName: "newsBannerTouch"
            anchors.fill: parent
            preventStealing: true
            onPressed: banner.beginGesture(mouse.x, mouse.y)
            onPositionChanged: banner.moveGesture(mouse.x, mouse.y)
            onReleased: banner.endGesture(mouse.x, mouse.y)
            onCanceled: { banner.pointerDown = false; if (banner.item !== null) dismissal.restart(); }
        }
    }
}
