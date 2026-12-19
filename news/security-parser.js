'use strict';

// ES5 / Node 6. Pure normalization: no network, device, clock or file access.
var crypto = require('crypto');
var cleanHtml = require('./feed-parser').cleanHtml;
var MAX_INPUT = 2 * 1024 * 1024;
var MAX_ROWS = 10000;
var TITLE_LIMIT = 180;
var SUMMARY_LIMIT = 1200;
var BODY_LIMIT = 8000;
var CVE_ID = /^CVE-[0-9]{4}-[0-9]{4,19}$/;

function fail(code) {
    var error = new Error(code);
    error.code = code;
    throw error;
}

function clip(text, length) {
    text = text.slice(0, length);
    if (/[\ud800-\udbff]$/.test(text)) text = text.slice(0, -1);
    return text;
}

function plain(value, length) {
    // Bound work even when a caller passes a pre-parsed object, not JSON bytes.
    return clip(cleanHtml(typeof value === 'string' ? value.slice(0, 65536) : ''), length);
}

function documentValue(input) {
    if (Buffer.isBuffer(input)) {
        if (input.length > MAX_INPUT) fail('input_too_large');
        input = input.toString('utf8');
    }
    if (typeof input === 'string') {
        if (Buffer.byteLength(input, 'utf8') > MAX_INPUT) fail('input_too_large');
        try { input = JSON.parse(input); } catch (ignore) { fail('invalid_json'); }
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('invalid_document');
    return input;
}

function rowsFrom(input) {
    var document = documentValue(input);
    if (!Array.isArray(document.vulnerabilities)) fail('invalid_schema');
    if (document.vulnerabilities.length > MAX_ROWS) fail('too_many_rows');
    return document.vulnerabilities;
}

function dateSeconds(value) {
    if (typeof value !== 'string' || value.length > 80) return null;
    // NVD timestamps omit a timezone; they must be interpreted as UTC on CGS1.
    // Date-only KEV dateAdded is midnight UTC. Never substitute now/lastModified.
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(value.trim());
    if (!m) return null;
    var y = +m[1], month = +m[2], day = +m[3];
    var hour = +(m[4] || 0), minute = +(m[5] || 0), second = +(m[6] || 0);
    var fraction = +(String(m[7] || '') + '000').slice(0, 3);
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
    var date = new Date(0);
    date.setUTCFullYear(y, month - 1, day);
    date.setUTCHours(hour, minute, second, fraction);
    if (date.getUTCFullYear() !== y || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    var offset = 0;
    if (m[8] && m[8].toUpperCase() !== 'Z') {
        var zone = m[8].replace(':', '');
        var zh = +zone.slice(1, 3), zm = +zone.slice(3, 5);
        if (zh > 23 || zm > 59) return null;
        offset = (zh * 60 + zm) * (zone.charAt(0) === '-' ? -1 : 1);
    }
    var result = Math.floor((date.getTime() - offset * 60000) / 1000);
    return isFinite(result) ? result : null;
}

function validCve(value) {
    return typeof value === 'string' && CVE_ID.test(value);
}

function baseItem(sourceId, source, id, description) {
    return {
        id: crypto.createHash('sha256').update(sourceId + '\n' + id, 'utf8').digest('hex'),
        channel: 'security',
        source_id: sourceId,
        source: source,
        title: clip(id + (description ? ' — ' + description.replace(/\s+/g, ' ') : ''), TITLE_LIMIT),
        summary: clip(description, SUMMARY_LIMIT),
        body: '',
        text_kind: 'summary',
        url: '',
        published_at: null,
        cves: [id],
        severity: 'unknown',
        cvss: null,
        kind: 'cve',
        exploited: false
    };
}

function metricValue(metrics) {
    if (!metrics || typeof metrics !== 'object') return null;
    var versions = ['cvssMetricV40', 'cvssMetricV31', 'cvssMetricV30', 'cvssMetricV2'];
    var labels = ['4.0', '3.1', '3.0', '2.0'];
    var pass, v, i, list, metric, data, severity, score;
    // Prefer Primary metrics in version order, then CNA/other Secondary metrics.
    // Never choose the highest numeric score across incompatible CVSS versions.
    for (pass = 0; pass < 2; pass += 1) {
        for (v = 0; v < versions.length; v += 1) {
            list = metrics[versions[v]];
            if (!Array.isArray(list)) continue;
            for (i = 0; i < Math.min(list.length, 100); i += 1) {
                metric = list[i];
                if (!metric || typeof metric !== 'object' || (metric.type === 'Primary') !== (pass === 0)) continue;
                data = metric.cvssData;
                if (!data || typeof data !== 'object') continue;
                severity = typeof data.baseSeverity === 'string' ? data.baseSeverity.toLowerCase() :
                    (v === 3 && typeof metric.baseSeverity === 'string' ? metric.baseSeverity.toLowerCase() : 'unknown');
                if (!/^(critical|high|medium|low)$/.test(severity)) severity = 'unknown';
                score = typeof data.baseScore === 'number' && isFinite(data.baseScore) && data.baseScore >= 0 && data.baseScore <= 10 ? data.baseScore : null;
                if (score !== null || severity !== 'unknown') return {
                    severity: severity, score: score, version: labels[v], source: plain(metric.source, 200)
                };
            }
        }
    }
    return null;
}

function descriptionOf(cve) {
    var descriptions = cve.descriptions;
    if (!Array.isArray(descriptions)) return '';
    var fallback = '', i, entry, text;
    for (i = 0; i < Math.min(descriptions.length, 100); i += 1) {
        entry = descriptions[i];
        if (!entry || typeof entry !== 'object') continue;
        text = plain(entry.value, 5000);
        if (!fallback && text) fallback = text;
        if (typeof entry.lang === 'string' && entry.lang.toLowerCase() === 'en' && text) return text;
    }
    return fallback;
}

function finish(items, limit) {
    var byId = Object.create(null);
    items.forEach(function (item) {
        var previous = byId[item.id];
        var revision = item.modified_at === null || item.modified_at === undefined ? item.published_at : item.modified_at;
        var oldRevision = previous && (previous.modified_at === null || previous.modified_at === undefined ? previous.published_at : previous.modified_at);
        if (!previous || (revision !== null && (oldRevision === null || revision > oldRevision))) byId[item.id] = item;
    });
    return Object.keys(byId).map(function (id) { return byId[id]; }).sort(function (a, b) {
        var at = a.published_at === null ? -Infinity : a.published_at;
        var bt = b.published_at === null ? -Infinity : b.published_at;
        if (at !== bt) return at > bt ? -1 : 1;
        return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
    }).slice(0, limit);
}

function parseNvd(input, now) {
    // now is intentionally not used to manufacture missing publication dates.
    var items = [];
    rowsFrom(input).forEach(function (row) {
        var cve = row && row.cve;
        if (!cve || typeof cve !== 'object' || !validCve(cve.id)) return;
        var status = plain(cve.vulnStatus, 80);
        var description = descriptionOf(cve);
        if (/^rejected$/i.test(status) || /^\*\*\s*reject\s*\*\*/i.test(description)) return;
        var item = baseItem('nvd', 'NVD', cve.id, description);
        item.url = 'https://nvd.nist.gov/vuln/detail/' + cve.id;
        item.published_at = dateSeconds(cve.published);
        item.cve_published_at = item.published_at;
        item.modified_at = dateSeconds(cve.lastModified);
        var metric = metricValue(cve.metrics);
        if (metric) {
            item.severity = metric.severity;
            item.cvss = metric.score;
            item.cvss_version = metric.version;
            item.cvss_source = metric.source;
        }
        var body = description;
        if (item.published_at !== null) body += '\n\nPublished in NVD: ' + new Date(item.published_at * 1000).toISOString();
        if (status) body += '\nNVD status: ' + status;
        if (metric) body += '\nCVSS ' + metric.version + ': ' + (metric.score === null ? 'unscored' : metric.score) +
            (metric.source ? ' (' + metric.source + ')' : '');
        item.body = clip(body.trim(), BODY_LIMIT);
        items.push(item);
    });
    return finish(items, 100);
}

function parseKev(input, now) {
    var items = [];
    rowsFrom(input).forEach(function (row) {
        if (!row || typeof row !== 'object' || !validCve(row.cveID)) return;
        var description = plain(row.shortDescription, 4000);
        var name = plain(row.vulnerabilityName, 500);
        var item = baseItem('cisa-kev', 'CISA KEV', row.cveID, name || description);
        item.summary = clip(description || name, SUMMARY_LIMIT);
        item.kind = 'kev';
        item.exploited = true;
        item.url = 'https://www.cisa.gov/known-exploited-vulnerabilities-catalog';
        item.published_at = dateSeconds(row.dateAdded);
        item.kev_added_at = item.published_at;
        var body = 'Added to CISA KEV: ' + (item.published_at === null ? 'date unavailable' : new Date(item.published_at * 1000).toISOString().slice(0, 10)) +
            '\nThis is the catalog addition date, not the first disclosure date.';
        var vendor = plain(row.vendorProject, 300), product = plain(row.product, 500);
        var action = plain(row.requiredAction, 2500);
        if (vendor) body += '\nVendor: ' + vendor;
        if (product) body += '\nProduct: ' + product;
        if (description || name) body += '\n\n' + (description || name);
        if (action) body += '\n\nRequired action (CISA): ' + action;
        item.body = clip(body, BODY_LIMIT);
        // KEV membership is evidence of exploitation, not a CVSS severity score.
        items.push(item);
    });
    return finish(items, 40);
}

module.exports = {parseNvd: parseNvd, parseKev: parseKev};
