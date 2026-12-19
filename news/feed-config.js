'use strict';
// Also usable as an offline installer check: node feed-config.js <feeds.json>
var crypto = require('crypto'), dns = require('dns'), fs = require('fs');
var net = require('net'), url = require('url');
var MIB = 1024 * 1024;
var DEFAULTS = [
    {id:'tass', name:'ТАСС', channel:'general', url:'https://tass.ru/rss/v2.xml',
        article_hosts:['tass.ru'], interval:60, limit:MIB, archive_bytes:2*MIB},
    {id:'rbc', name:'РБК', channel:'general', url:'https://rssexport.rbc.ru/rbcnews/news/30/full.rss',
        article_hosts:['rbc.ru','www.rbc.ru','www.rbc.ua'], interval:60, limit:MIB, archive_bytes:4*MIB},
    {id:'interfax', name:'Интерфакс', channel:'general', url:'https://www.interfax.ru/rss',
        article_hosts:['interfax.ru','www.interfax.ru'], interval:60, limit:MIB, archive_bytes:2*MIB},
    {id:'nvd', name:'NVD', channel:'security', interval:1800, limit:2*MIB, archive_bytes:3*MIB},
    {id:'cisa-kev', name:'CISA KEV', channel:'security',
        url:'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json',
        interval:1800, limit:3*MIB, archive_bytes:MIB}
];
function invalid() { throw new Error('invalid_feed_config'); }
function fields(obj, allowed) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) ||
        Object.keys(obj).some(function (key) { return allowed.indexOf(key) < 0; })) invalid();
}
function parseAddress(address) {
    if (typeof address !== 'string' || address.length > 2048 ||
        /[^\x21-\x7e]|[\\#]|%(?![\da-fA-F]{2})/.test(address)) invalid();
    // Parse the authority independently of the legacy Node 6 URL parser.
    var match = /^https:\/\/([a-z0-9.-]+)(?:[\/?]|$)/i.exec(address);
    if (!match) invalid();
    var host = match[1].toLowerCase(), parts = host.split('.');
    if (host.length > 253 || parts.length < 2 ||
        !/^[a-z]/.test(parts[parts.length - 1]) ||
        /(?:^|\.)(?:localhost|local|internal|lan|home|home\.arpa)$/.test(host) ||
        parts.some(function (part) { return !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part); })) invalid();
    var parsed = url.parse(address);
    if (parsed.protocol !== 'https:' || parsed.hostname !== host || parsed.auth ||
        parsed.port || parsed.hash || !parsed.path || parsed.path[0] !== '/') invalid();
    return parsed;
}
function publicIPv4(address) {
    if (!net.isIPv4(address)) return false;
    var v = address.split('.').map(Number), a = v[0], b = v[1], c = v[2];
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
        (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b < 32) ||
        (a === 192 && ((b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99) || b === 168)) ||
        (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
        (a === 203 && b === 0 && c === 113));
}
function lookupPublic(host, options, callback) {
    // Pass the checked address straight into the socket. Keep the requested
    // hostname for TLS certificate verification, including after redirects.
    dns.lookup(host, {family:4, all:true}, function (err, results) {
        var usable = !err && results && results.filter(function(a) { return publicIPv4(a.address); });
        if (!usable || !usable.length) { callback(new Error('feed_dns')); return; }
        if (options && options.all) callback(null, usable);
        else callback(null, usable[0].address, 4);
    });
}
function configure(config) {
    fields(config, ['defaults', 'feeds']);
    var ids = DEFAULTS.map(function (s) { return s.id; });
    var chosen = config.defaults === undefined ? ids : config.defaults;
    var custom = config.feeds === undefined ? [] : config.feeds;
    if (!Array.isArray(chosen) || chosen.length > ids.length ||
        !Array.isArray(custom) || custom.length > 8) invalid();
    var sources = chosen.map(function (id, index) {
        if (ids.indexOf(id) < 0 || chosen.indexOf(id) !== index) invalid();
        return DEFAULTS[ids.indexOf(id)];
    });
    custom.forEach(function (item) {
        fields(item, ['name','url','channel']);
        var name = typeof item.name === 'string' ? item.name.trim() : '';
        var channel = item.channel === undefined ? 'general' : item.channel;
        if (!name || name.length > 40 || /[\x00-\x1f\x7f<>]/.test(item.name) ||
            (channel !== 'general' && channel !== 'security')) invalid();
        var parsed = parseAddress(item.url);
        if (sources.some(function(s) { return s.url === parsed.href; })) invalid();
        // A feed's position in the list does not change its archive identity.
        // Never derive local paths or log messages directly from user input.
        var id = 'custom-' + crypto.createHash('sha256').update(channel+'\n'+parsed.href).digest('hex').slice(0,24);
        sources.push({id:id, name:name, url:parsed.href, channel:channel, custom:true,
            interval:channel === 'security' ? 1800 : 60, limit:MIB, archive_bytes:MIB/2});
    });
    return sources;
}
function load(file, allowMissing) {
    try {
        var stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > 32768) invalid();
        return configure(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')));
    } catch (e) {
        if (allowMissing && e.code === 'ENOENT') return DEFAULTS.slice();
        // Parser errors may contain the private feed address.
        invalid();
    }
}
module.exports = {defaults:DEFAULTS, configure:configure, load:load,
    parseAddress:parseAddress, publicIPv4:publicIPv4, lookupPublic:lookupPublic};
if (require.main === module) {
    try {
        if (process.argv.length !== 3) invalid();
        load(process.argv[2], false);
        console.log('Feed configuration OK');
    } catch (_) {
        process.stderr.write('Feed configuration missing or invalid\n');
        process.exitCode = 1;
    }
}
