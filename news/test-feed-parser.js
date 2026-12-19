'use strict';
var assert = require('assert');
var fs = require('fs');
var path = require('path');
var parser = require('./feed-parser');
var source = {id: 'example', name: 'Example', channel: 'general', url: 'https://news.example/feed.xml', article_hosts: ['news.example']};
var count = 0;
function check(name, fn) { fn(); count += 1; console.log('ok ' + name); }
function fixture(name) { return fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'); }
function rss(items, namespaces) { return '<rss version="2.0" ' + (namespaces || '') + '><channel>' + items + '</channel></rss>'; }
function rejects(xml, code) {
    assert.throws(function () { parser.parseFeed(xml, source, 0); }, function (e) { return e.code === code && e.message === code; });
}
check('RSS summaries, RBC full text, content:encoded, null dates, duplicates', function () {
    var items = parser.parseFeed(fixture('rss-general.xml'), source, 1794672000);
    assert.strictEqual(items.length, 4);
    assert.strictEqual(items[0].title, 'Полная статья');
    assert.strictEqual(items[0].text_kind, 'full');
    assert.strictEqual(items[0].body, 'Первый абзац.\n\nВторой "абзац".');
    assert.strictEqual(items[0].summary, 'Кратко.');
    assert.strictEqual(items[1].text_kind, 'summary');
    assert.strictEqual(items[1].body, 'Анонс & детали.');
    assert.strictEqual(items[1].url, 'https://news.example/story/summary');
    assert.strictEqual(items[2].body, 'Complete content.');
    assert.strictEqual(items[2].published_at, null);
    assert.strictEqual(items[3].body, '');
    assert.strictEqual(items[3].url, '');
    assert.strictEqual(items[0].published_at, Date.parse('2026-11-14T16:05:00Z') / 1000);
    assert.strictEqual(items[0].kind, 'news');
    assert.deepStrictEqual(items[0].cves, []);
    assert.strictEqual(items[0].severity, 'unknown');
    assert.strictEqual(items[0].cvss, null);
    assert.strictEqual(items[0].exploited, false);
});
check('Atom alternate links, XHTML paragraphs, updated fallback, remote content not read', function () {
    var items = parser.parseFeed(fixture('atom-news.xml'), source);
    assert.strictEqual(items.length, 2);
    assert.strictEqual(items[0].title, 'A & B');
    assert.strictEqual(items[0].url, 'https://news.example/article/atom');
    assert.strictEqual(items[0].body, 'First paragraph.\n\nSecond.');
    assert.strictEqual(items[1].text_kind, 'summary');
    assert.strictEqual(items[1].body, 'Available summary.');
    assert.strictEqual(items[1].url, '');
});
check('HTML scripts, styles, comments, entities, Unicode and paragraph breaks', function () {
    assert.strictEqual(parser.cleanHtml('<style>hidden</style><!-- comment --><p>A&nbsp;&amp; B</p><p>&#x1F600; &#169; &mdash;</p><script src="x">bad</script>'), 'A & B\n\n😀 © —');
    assert.strictEqual(parser.cleanHtml('&amp;lt;script&amp;gt;bad()&amp;lt;/script&amp;gt;safe'), 'safe');
    assert.strictEqual(parser.cleanHtml('<script>unfinished'), '');
    assert.strictEqual(parser.cleanHtml('x<br/>y\u0000'), 'x\ny');
    assert.strictEqual(parser.cleanHtml('&#0; &#xD800; &#x110000;'), '� � �');
    assert.strictEqual(parser.cleanHtml(null), '');
});
check('DTD/XXE/entity declarations rejected without resolution', function () {
    rejects('<!DOCTYPE rss SYSTEM "file:///etc/passwd">' + rss(''), 'forbidden_declaration');
    rejects('<!DOCTYPE rss [<!ENTITY x SYSTEM "https://invalid.example/">]>' + rss('<item><title>&x;</title></item>'), 'forbidden_declaration');
    rejects('<!ENTITY x "hello">' + rss(''), 'forbidden_declaration');
    rejects(rss('<item><title>&unknown;</title></item>'), 'invalid_xml');
});
check('Strict XML and feed format validation', function () {
    rejects(rss('<item><title>x</item>'), 'invalid_xml');
    rejects('<html><body>not a feed</body></html>', 'unsupported_feed');
    rejects('', 'invalid_xml');
    assert.deepStrictEqual(parser.parseFeed(rss(''), source), []);
    assert.deepStrictEqual(parser.parseFeed(rss('<item/>'), source), []);
});
check('Only exact content namespaces grant full text', function () {
    var item = parser.parseFeed(rss('<item><title>T</title><description>S</description><other:full-text>Not trusted field</other:full-text></item>', 'xmlns:other="https://wrong.example"'), source)[0];
    assert.strictEqual(item.body, 'S');
    assert.strictEqual(item.text_kind, 'summary');
});
check('URL allowlist, schemes, credentials, lookalike hosts and relative paths', function () {
    assert.strictEqual(parser.safeUrl('/read?a=1#part', source), 'https://news.example/read?a=1');
    ['https://news.example.evil.test/read','//evil.test/x','file:///etc/passwd','data:text/html,test','https://user:pass@news.example/x','https://news.example:9999/x','https://news.example\\@evil.test/x'].forEach(function (value) { assert.strictEqual(parser.safeUrl(value, source), ''); });
    assert.strictEqual(parser.safeUrl('http://news.example/read', source), 'http://news.example/read');
});
check('Missing or incomplete dates stay null; explicit ISO/RFC timezones parse', function () {
    [null, '', 'today', 'May 1', '2026-11-14T12:00:00', '14 Nov 2026 12:00:00', '2026-02-31T00:00:00Z', '31 Feb 2026 12:00:00 GMT', '2026-11-14T24:01:00Z'].forEach(function (value) { assert.strictEqual(parser.parseDate(value), null); });
    assert.strictEqual(parser.parseDate('2026-11-14T20:00:00+04:00'), parser.parseDate('Sat, 14 Nov 2026 19:00:00 +0300'));
});
check('Stable source-scoped IDs and dedup', function () {
    var xml = rss('<item><title>One</title><guid>stable</guid></item><item><title>Two</title><guid>stable</guid></item>');
    var a = parser.parseFeed(xml, source);
    assert.strictEqual(a.length, 1);
    assert(/^[a-f0-9]{64}$/.test(a[0].id));
    assert.strictEqual(a[0].id, parser.parseFeed(xml, source, 2000000000)[0].id);
    assert.notStrictEqual(a[0].id, parser.parseFeed(xml, {id:'other',name:'Other',url:source.url})[0].id);
});
check('Maximum 50 newest records after sorting', function () {
    var parts = [], i;
    for (i = 0; i < 60; i += 1) parts.push('<item><title>n' + i + '</title><guid>' + i + '</guid><pubDate>2026-11-14T12:' + ('0' + i).slice(-2) + ':00Z</pubDate></item>');
    var items = parser.parseFeed(rss(parts.join('')), source);
    assert.strictEqual(items.length, 50);
    assert.strictEqual(items[0].title, 'n59');
    assert.strictEqual(items[49].title, 'n10');
});
check('Display lengths bounded; nonempty full text alone enables full mode', function () {
    var xml = rss('<item><title>' + new Array(301).join('t') + '</title><description>' + new Array(2001).join('s') + '</description><content:encoded>' + new Array(17001).join('b') + '</content:encoded></item>', 'xmlns:content="http://purl.org/rss/1.0/modules/content/"');
    var item = parser.parseFeed(xml, source)[0];
    assert.strictEqual(item.title.length, 240); assert.strictEqual(item.summary.length, 1800); assert.strictEqual(item.body.length, 16000);
    item = parser.parseFeed(rss('<item><title>T</title><description>' + new Array(3001).join('s') + '</description></item>'), source)[0];
    assert.strictEqual(item.summary.length, 1800); assert.strictEqual(item.body.length, 3000); assert.strictEqual(item.text_kind, 'summary');
    item = parser.parseFeed(rss('<item><title>T</title><description>S</description><r:full-text><![CDATA[<script>bad</script>]]></r:full-text></item>', 'xmlns:r="https://www.rbc.ru"'), source)[0];
    assert.strictEqual(item.text_kind, 'summary');
});
check('Size and depth limits, including ignored entry fields and multibyte text', function () {
    rejects(new Array(1024*1024+2).join('x'), 'input_too_large');
    rejects(new Array(400000).join('€'), 'input_too_large');
    rejects(rss('<item><title>T</title><ignored>' + new Array(65538).join('x') + '</ignored></item>'), 'entry_too_large');
    rejects(rss('<item><title>T</title>' + new Array(49).join('<x>') + new Array(49).join('</x>') + '</item>'), 'depth_limit');
    rejects(rss('<item><title>T</title><x value="' + new Array(65538).join('x') + '"/></item>'), 'entry_too_large');
    rejects(rss('<item><title>T</title><description>' + new Array(10001).join('<b></b>') + '</description></item>'), 'entry_too_large');
});
console.log('Passed ' + count + ' synthetic feed parser checks; no network or API key.');
