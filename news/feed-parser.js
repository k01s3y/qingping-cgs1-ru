'use strict';

// Host-independent ES5 / Node 6 feed parsing. No sockets, filesystem or article fetches.
var crypto = require('crypto');
var url = require('url');
var sax = require('./vendor/sax');
var MAX_INPUT = 1024 * 1024;
var MAX_ENTRY = 64 * 1024;
var MAX_DEPTH = 48;
var ATOM = 'http://www.w3.org/2005/Atom';
var CONTENT = 'http://purl.org/rss/1.0/modules/content/';
var RBC = 'https://www.rbc.ru';
var hasOwn = Object.prototype.hasOwnProperty;

function fail(code) {
    var error = new Error(code);
    error.code = code;
    throw error;
}

function codePoint(number) {
    if (!isFinite(number) || number <= 0 || number > 0x10ffff ||
            (number >= 0xd800 && number <= 0xdfff)) return '\ufffd';
    if (number <= 0xffff) return String.fromCharCode(number);
    number -= 0x10000;
    return String.fromCharCode(0xd800 + (number >> 10), 0xdc00 + (number & 1023));
}

function decodeEntities(text) {
    return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]+);/gi, function (whole, entity) {
        if (entity.charAt(0) === '#') {
            return codePoint(entity.charAt(1).toLowerCase() === 'x' ?
                parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10));
        }
        return hasOwn.call(sax.ENTITIES, entity) ? String(sax.ENTITIES[entity]) : whole;
    });
}

function cleanHtml(value) {
    var text = typeof value === 'string' ? value : '';
    var before, i;
    // XML already decoded one level; feeds often contain HTML-escaped HTML as well.
    for (i = 0; i < 4; i += 1) {
        before = text;
        text = decodeEntities(text);
        if (text === before) break;
    }
    text = text.replace(/<!--[^]*?(?:-->|$)/g, '');
    text = text.replace(/<(script|style)\b[^>]*>[^]*?(?:<\/\1\s*>|$)/gi, '');
    text = text.replace(/<\/?(?:p|div|li|ul|ol|section|article|h[1-6]|pre|blockquote|tr|table|br|hr)\b[^>]*>/gi, '\n');
    text = text.replace(/<[^>]*>/g, '').replace(/<\/?[a-z!][^>]*$/gi, '');
    return text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ')
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
        .replace(/[\t \f]+/g, ' ').replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n').trim();
}

function clipped(text, limit) {
    var result = text.slice(0, limit);
    // Avoid a lone UTF-16 high surrogate when a display limit cuts an emoji.
    if (/[\ud800-\udbff]$/.test(result)) result = result.slice(0, -1);
    return result;
}

function safeUrl(candidate, source) {
    if (typeof candidate !== 'string' || !candidate.trim()) return '';
    candidate = candidate.trim();
    if (/[\x00-\x20\x7f\\]/.test(candidate)) return '';
    try {
        var base = url.parse(source.url || '');
        var resolved = url.parse(url.resolve(source.url || '', candidate));
        var hosts = (source.article_hosts || []).concat(base.hostname || '');
        var allowed = hosts.some(function (host) {
            return typeof host === 'string' && host.toLowerCase() === (resolved.hostname || '').toLowerCase();
        });
        if (!allowed || resolved.auth || !/^https?:$/.test(resolved.protocol || '')) return '';
        if (resolved.port && resolved.port !== '80' && resolved.port !== '443') return '';
        resolved.hash = null;
        return url.format(resolved);
    } catch (ignore) { return ''; }
}

function parseDate(value) {
    if (typeof value !== 'string') return null;
    var text = value.trim();
    // A missing year or timezone must not acquire the device's date or timezone.
    var iso = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))?$/i;
    var rfc = /^(?:[a-z]{3},?\s+)?\d{1,2}\s+[a-z]{3}\s+\d{2,4}\s+\d{1,2}:\d{2}(?::\d{2})?\s+(?:[+-]\d{4}|UT|UTC|GMT|[ECMP][SD]T)$/i;
    if (!iso.test(text) && !rfc.test(text)) return null;
    var parts = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
    var year, month, day;
    if (parts) {
        year = Number(parts[1]); month = Number(parts[2]); day = Number(parts[3]);
    } else {
        parts = /(?:^|\s)(\d{1,2})\s+([a-z]{3})\s+(\d{2,4})\s/i.exec(text);
        day = Number(parts[1]);
        month = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(parts[2].toLowerCase()) + 1;
        year = Number(parts[3]);
        if (parts[3].length === 2) year += year < 50 ? 2000 : 1900;
    }
    var days = [31, (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (month < 1 || month > 12 || day < 1 || day > days[month - 1]) return null;
    parts = /(?:T|\s)(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(text);
    if (parts && (Number(parts[1]) > 23 || Number(parts[2]) > 59 || Number(parts[3] || 0) > 59)) return null;
    var milliseconds = Date.parse(text);
    return isFinite(milliseconds) ? Math.floor(milliseconds / 1000) : null;
}

function attribute(node, name) {
    var value = node.attributes[name];
    return value && typeof value === 'object' ? value.value : (value || '');
}

function normalize(raw, source) {
    var title = clipped(cleanHtml(raw.title), 240);
    var description = cleanHtml(raw.summary);
    var summary = clipped(description, 1800);
    var full = cleanHtml(raw.full);
    var body = clipped(full || description, 16000);
    if (!title && !summary && !body) return null;
    var articleUrl = safeUrl(raw.link, source);
    var identity = cleanHtml(raw.guid) || articleUrl || title || summary;
    return {
        id: crypto.createHash('sha256').update(source.id + '\n' + identity, 'utf8').digest('hex'),
        channel: source.channel || 'general',
        source_id: source.id,
        source: source.name,
        title: title,
        summary: summary,
        body: body,
        text_kind: full ? 'full' : 'summary',
        // Relative article links can repeat a private feed path or query.
        // Custom feeds only need the link for stable article IDs.
        url: source.custom ? '' : articleUrl,
        published_at: parseDate(raw.published) !== null ? parseDate(raw.published) : parseDate(raw.updated),
        cves: [],
        severity: 'unknown',
        cvss: null,
        kind: 'news',
        exploited: false
    };
}

function parseFeed(xml, source, now) {
    // now deliberately does not fill missing dates: callers decide notification freshness.
    if (!source || typeof source.id !== 'string' || typeof source.name !== 'string') fail('invalid_source');
    if (Buffer.isBuffer(xml)) {
        if (xml.length > MAX_INPUT) fail('input_too_large');
        xml = xml.toString('utf8');
    }
    if (typeof xml !== 'string') fail('invalid_input');
    if (Buffer.byteLength(xml, 'utf8') > MAX_INPUT) fail('input_too_large');
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) fail('forbidden_declaration');
    var parser = sax.parser(true, {xmlns: true, strictEntities: true, position: false});
    var stack = [], mode = '', entry = null, capture = null, items = [], sequence = 0;

    function count(text) {
        if (entry) {
            entry.bytes += Buffer.byteLength(text, 'utf8');
            if (entry.bytes > MAX_ENTRY) fail('entry_too_large');
        }
    }
    function text(value) {
        count(value);
        if (capture) capture.text += value;
    }
    parser.onerror = function () { fail('invalid_xml'); };
    parser.ondoctype = function () { fail('forbidden_declaration'); };
    parser.ontext = text;
    parser.oncdata = text;
    parser.oncomment = count;
    parser.onprocessinginstruction = function (instruction) { count(instruction.body || ''); };
    parser.onopentag = function (node) {
        stack.push(node);
        if (stack.length > MAX_DEPTH) fail('depth_limit');
        if (stack.length === 1) {
            if (node.local === 'rss' && !node.uri && attribute(node, 'version') === '2.0') mode = 'rss';
            else if (node.local === 'feed' && node.uri === ATOM) mode = 'atom';
            else fail('unsupported_feed');
        }
        if (!entry && ((mode === 'rss' && stack.length === 3 && stack[1].local === 'channel' && node.local === 'item' && !node.uri) ||
                (mode === 'atom' && stack.length === 2 && node.local === 'entry' && node.uri === ATOM))) {
            entry = {depth: stack.length, bytes: 0, raw: {}};
        }
        if (!entry) return;
        Object.keys(node.attributes).forEach(function (key) {
            count(attribute(node, key));
        });
        if (capture) {
            // Preserve XHTML paragraphs as markup for the common text-only sanitizer.
            var opening = '<' + node.local + '>';
            count(opening);
            capture.text += opening;
            return;
        }
        if (stack.length !== entry.depth + 1) return;
        var field = '';
        if (mode === 'rss') {
            if (!node.uri) field = {title: 'title', description: 'summary', guid: 'guid', link: 'link', pubDate: 'published'}[node.local] || '';
            if (node.local === 'encoded' && node.uri === CONTENT) field = 'full';
            if (node.local === 'full-text' && node.uri === RBC) field = 'full';
        } else if (node.uri === ATOM) {
            field = {title: 'title', summary: 'summary', id: 'guid', published: 'published', updated: 'updated'}[node.local] || '';
            if (node.local === 'link' && (!attribute(node, 'rel') || attribute(node, 'rel') === 'alternate')) {
                var href = attribute(node, 'href');
                if (!entry.raw.link || safeUrl(href, source)) entry.raw.link = href;
            }
            if (node.local === 'content' && !attribute(node, 'src') &&
                    /^(?:text|html|xhtml|text\/plain|text\/html)?$/.test(attribute(node, 'type'))) field = 'full';
        }
        if (field) capture = {field: field, depth: stack.length, text: ''};
    };
    parser.onclosetag = function () {
        var node = stack[stack.length - 1];
        if (capture && stack.length > capture.depth) {
            var closing = '</' + node.local + '>';
            count(closing);
            capture.text += closing;
        }
        if (capture && stack.length === capture.depth) {
            // Preserve the first nonempty value; repeated metadata must not grow without bound.
            if (!entry.raw[capture.field]) entry.raw[capture.field] = capture.text;
            capture = null;
        }
        if (entry && stack.length === entry.depth) {
            var item = normalize(entry.raw, source);
            if (item) items.push({item: item, sequence: sequence++});
            entry = null;
        }
        stack.pop();
    };
    try {
        parser.write(xml).close();
    } catch (error) {
        if (error && /^(invalid_xml|forbidden_declaration|depth_limit|entry_too_large|unsupported_feed)$/.test(error.code || '')) throw error;
        fail('invalid_xml');
    }
    if (!mode || stack.length) fail('invalid_xml');
    items.sort(function (a, b) {
        var aTime = a.item.published_at === null ? -Infinity : a.item.published_at;
        var bTime = b.item.published_at === null ? -Infinity : b.item.published_at;
        return aTime === bTime ? a.sequence - b.sequence : (aTime > bTime ? -1 : 1);
    });
    var seen = Object.create(null), result = [];
    items.some(function (wrapper) {
        if (!seen[wrapper.item.id]) {
            seen[wrapper.item.id] = true;
            result.push(wrapper.item);
        }
        return result.length === 50;
    });
    return result;
}

module.exports = {parseFeed: parseFeed, cleanHtml: cleanHtml, safeUrl: safeUrl, parseDate: parseDate};
