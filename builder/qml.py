"""Targeted QML edits for compatible CGS1 pages. All stock text comes from the device."""

from __future__ import annotations

import re


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def replace_once(text: str, before: str, after: str) -> str:
    require(text.count(before) == 1, f"Replacement not unique: {before!r}")
    return text.replace(before, after, 1)


RU_MARKER = 'qsTranslate("LanguagePage","Language")==="Язык"'
MENU_PATHS = {"/Modules/Language/LanguagePage.qml", "/Guide/Language.qml"}
DATE_PATHS = {
    "/Modules/DateTime/DateTimePage.qml",
    "/ScreenSaver/FlipClock/FlipClockPage.qml",
    "/ScreenSaver/FlipClock/FlipClockWithReadingsPage.qml",
    "/ScreenSaver/AnalogClock/AnalogClockPage.qml",
}


def date_expression(original: str, format_string: str) -> str:
    # Read the original notified property even in Russian, so clock changes
    # re-evaluate the binding. Both implementations use the device system clock.
    return (RU_MARKER + '?(' + original +
            ',new Date().toLocaleDateString(Qt.locale("ru"),"' +
            format_string + '")):' + original)


def week_expression(original: str) -> str:
    return ('(' + RU_MARKER + '?(' + original +
            ',new Date().toLocaleDateString(Qt.locale("ru"),"ddd")):' + original + ')')


def replace_menu(text: str) -> str:
    pattern = r'model: ListModel \{\s*(?:ListElement \{[^{}]*\}\s*){3}\}'
    model = '''model: ListModel {
        ListElement { text: "Русский"; value: 4098 }
        ListElement { text: "English"; value: 4097 }
    }'''
    text, count = re.subn(pattern, model, text)
    require(count == 1, "Expected exactly one three-choice language model")
    return text


def localize(resources: dict[str, bytes]) -> dict[str, bytes]:
    edits = {}
    for path in sorted(MENU_PATHS | DATE_PATHS):
        text = resources[path].decode("utf-8")
        if path in MENU_PATHS:
            text = replace_menu(text)
            text = replace_once(text, 'id: control', 'id: control\n    property bool isRU: ' + RU_MARKER)
        if path == "/Modules/Language/LanguagePage.qml":
            text = replace_once(text, "visible: wrapper.value === global.language",
                                "visible: wrapper.value === (control.isRU ? 4098 : 4097)")
            text = replace_once(text, "property var language : global.language",
                                "property var language: control.isRU ? 4098 : 4097")
            require('global.language = language;\n                global.doReboot()' in text,
                    "Stock language/restart handler changed")
        elif path == "/Guide/Language.qml":
            text = replace_once(text, 'text: comboBox.currentIndex < 2 ? "下一步" : "Next"',
                                'text: comboBox.currentValue === 4098 ? "Далее" : "Next"')
            text = replace_once(text, "onClicked: control.gotoNext()", '''onClicked: {
                        var selected = comboBox.currentValue;
                        if (selected !== 4097 && selected !== 4098) return;
                        if (selected !== (control.isRU ? 4098 : 4097)) {
                            global.language = selected;
                            global.doReboot();
                        } else {
                            control.gotoNext();
                        }
                    }''')
            text = replace_once(text, "currentValue: global.language",
                                "currentValue: control.isRU ? 4098 : 4097")
            text = replace_once(text, "                    onCurrentValueChanged: global.language = currentValue\n", "")
            require("onCurrentValueChanged" not in text, "Guide must not change locale on selection")
        elif path == "/Modules/DateTime/DateTimePage.qml":
            text = replace_once(text, "childText: datetimeManager.datetimeData.dateStringFormat2",
                                "childText: " + date_expression("datetimeManager.datetimeData.dateStringFormat2", "dd.MM.yyyy"))
        else:
            text = replace_once(text, "datetimeManager.datetimeData.weekString",
                                week_expression("datetimeManager.datetimeData.weekString"))
        edits[path] = text.encode("utf-8")
    require(len(edits) == 6, "Unexpected QML count")
    return edits


WEATHER_URL = "file:///data/custom/cgs1-weather/YandexWeatherPage.qml"
LOADER_QML = f'''import QtQuick 2.0

Item {{
    Loader {{
        id: weatherPage
        anchors.fill: parent
        asynchronous: true
        source: "{WEATHER_URL}"
    }}
    Text {{
        anchors.centerIn: parent
        visible: weatherPage.status === Loader.Error
        color: "white"
        font.pixelSize: 28
        text: qsTranslate("LanguagePage", "Language") === "Язык"
              ? "Погода недоступна" : "Weather unavailable"
    }}
    function restore() {{
        if (weatherPage.item && typeof weatherPage.item.restore === "function")
            weatherPage.item.restore();
    }}
}}
'''.encode("utf-8")


PAGE_URL = "file:///data/custom/cgs1-news/NewsPage.qml"
BANNER_URL = "file:///data/custom/cgs1-news/NewsBanner.qml"


def carousel(source: bytes) -> bytes:
    text = source.decode("utf-8")
    anchor = '''                        source: "qrc:/Main/Views/AirDatas/AirDatasView2.qml"
                    }'''
    text = replace_once(text, anchor, anchor + '''
                    ListElement {
                        name: "newsView"
                        source: "''' + PAGE_URL + '''"
                    }''')
    text = replace_once(text, "                        source: model.source",
                        '                        asynchronous: model.name === "newsView"\n                        source: model.source')
    text = replace_once(text, "                                loader.item.restore()",
                        '''                                if (loader.item && typeof loader.item.restore === "function")
                                    loader.item.restore()''')
    text = replace_once(text, "                        source: model.source",
                        '''                        source: model.source
                        onLoaded: if (model.name === "newsView" && newsBanner.item) newsBanner.item.deliverPending()''')
    text = replace_once(text, "                onCurrentIndexChanged: {",
                        '''                onCurrentItemChanged: if (newsBanner.item) newsBanner.item.deliverPending()
                onCurrentIndexChanged: {''')
    text = replace_once(text, "            // 页面指示器", '''            Loader {
                id: newsBanner
                x: 0; y: 82; width: parent.width; z: 20
                active: stackView.depth === 1
                source: "''' + BANNER_URL + '''"
                Connections {
                    target: newsBanner.item
                    onOpenNews: newsBanner.item.openInCarousel(id, channel, view, model)
                }
            }
            // 页面指示器''')
    require(text.count('name: "newsView"') == 1 and text.count(PAGE_URL) == 1,
            "News carousel entry is not unique")
    # The stock carousel waits for the vendor clock to be configured before
    # inserting the summary page. Our page obtains its own time and weather.
    insert = 'insertPage("airDatasView", "summaryView", "qrc:/Main/Views/Summary/SummaryView.qml");'
    require(text.count(insert) == 2, "Native weather hooks changed")
    initial = ("                        // 时间已初始化，则显示汇总界面\n"
               "                        if (datetimeManager.isInitialized) {\n"
               "                            " + insert + "\n"
               "                        }")
    # Keep the second native hook. insertPage ignores duplicate page names.
    text = replace_once(text, initial, "                        " + insert)
    return text.encode("utf-8")


def edits(resources: dict[str, bytes]) -> dict[str, bytes]:
    result = localize(resources)
    result["/Main/MainPage.qml"] = carousel(resources["/Main/MainPage.qml"])
    for name, content in result.items():
        # These exact stock pages contain no multiline strings. Keep line
        # boundaries so JavaScript's automatic semicolon insertion is unchanged.
        content = b"".join(line.lstrip(b" \t") for line in content.splitlines(keepends=True))
        if "/DateTime/" in name or "/FlipClock/" in name:
            content = b"".join(line for line in content.splitlines(keepends=True)
                               if line.strip() and not line.startswith(b"//"))
        if "/FlipClock/" in name:
            # Remove four unreferenced ids, then trim property delimiters to
            # fit the original resource slots using standard zlib.
            content, count = re.subn(rb"(?m)^id: (weather|minute|hour|date)\n", b"", content)
            require(count == 4, "Unexpected flip clock properties")
            content = re.sub(rb"(?m)^([\w.]+): ", rb"\1:", content)
        result[name] = content
    result["/Main/Views/Summary/SummaryView.qml"] = LOADER_QML
    return result
