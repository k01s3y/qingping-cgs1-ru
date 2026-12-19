'use strict';
// CGS1 / Node 6. No dependencies. Network credentials never enter the UI DTO.
var fs = require('fs'), path = require('path'), http = require('http');
var https = require('https'), crypto = require('crypto');
var weatherSchedule = require('./weather-schedule');
var BASE = '/data/custom/cgs1-weather';
var PORT = 8766, HOUR = 3600, DAY = 86400;
var lastTransportCode = '';
function transportDiagnostic(code) {
    if (typeof code !== 'string' || !/^[A-Z0-9_]{1,48}$/.test(code) || code === lastTransportCode) return;
    lastTransportCode = code;
    process.stderr.write('weather: transport ' + code + '\n');
}
function parseLocation(value) {
    if (!value || typeof value.city !== 'string' || !value.city.trim() ||
            value.city.trim().length > 64 || /[\x00-\x1f\x7f<>]/.test(value.city) ||
            typeof value.lat !== 'number' || !isFinite(value.lat) || Math.abs(value.lat) > 90 ||
            typeof value.lon !== 'number' || !isFinite(value.lon) || Math.abs(value.lon) > 180 ||
            typeof value.utcOffsetMinutes !== 'number' || !isFinite(value.utcOffsetMinutes) ||
            value.utcOffsetMinutes % 1 !== 0 || value.utcOffsetMinutes < -720 ||
            value.utcOffsetMinutes > 840) throw new Error('location');
    return {city:value.city.trim(), lat:value.lat, lon:value.lon, utcOffsetMinutes:value.utcOffsetMinutes};
}
function publicLocation(loc) {
    return loc ? {name_ru:loc.city, name_en:loc.city, utc_offset_seconds:loc.utcOffsetMinutes * 60} : null;
}
function queryFor(loc) {
    loc = parseLocation(loc);
    // Only validated finite numbers are inserted. The city is a local display label.
    return '{ weatherByPoint(request: {lat: ' + loc.lat + ', lon: ' + loc.lon + '}) {' +
        ' now { temperature feelsLike windSpeed condition icon(format: PNG_128) }' +
        ' forecast { hours(first: 48) { edges { node { timestamp temperature icon(format: PNG_128) } } } } } }';
}
function readConfig(base) {
    var config = {location:null, error:null};
    function readText(name) {
        return fs.readFileSync(path.join(base, name), 'utf8').replace(/^\uFEFF/, '').trim();
    }
    try {config.location = parseLocation(JSON.parse(readText('location.json')));}
    catch (_) {config.error = 'setup_location';}
    try {
        var key = readText('key');
        if (!/^[\x21-\x7e]{1,512}$/.test(key)) throw new Error('key');
        config.key = key;
    } catch (_) {config.error = 'setup_key';}
    if (!config.error) {
        try {
            config.ca = fs.readFileSync(path.join(base, 'cacert.pem'));
            if (!config.ca.length) throw new Error('ca');
        } catch (_) {config.error = 'setup_ca';}
    }
    return config;
}
var CONDITIONS = {
    CLEAR: ['Ясно', 'Clear'], PARTLY_CLOUDY: ['Малооблачно', 'Partly cloudy'],
    CLOUDY: ['Облачно с прояснениями', 'Cloudy'], OVERCAST: ['Пасмурно', 'Overcast'],
    DRIZZLE: ['Морось', 'Drizzle'], LIGHT_RAIN: ['Небольшой дождь', 'Light rain'],
    RAIN: ['Дождь', 'Rain'], MODERATE_RAIN: ['Дождь', 'Rain'],
    HEAVY_RAIN: ['Сильный дождь', 'Heavy rain'], CONTINUOUS_HEAVY_RAIN: ['Затяжной дождь', 'Persistent rain'],
    SHOWERS: ['Ливень', 'Showers'], WET_SNOW: ['Мокрый снег', 'Sleet'],
    LIGHT_SNOW: ['Небольшой снег', 'Light snow'], SNOW: ['Снег', 'Snow'],
    SNOW_SHOWERS: ['Снегопад', 'Snow showers'], HAIL: ['Град', 'Hail'],
    THUNDERSTORM: ['Гроза', 'Thunderstorm'], THUNDERSTORM_WITH_RAIN: ['Дождь с грозой', 'Thunderstorm with rain'],
    THUNDERSTORM_WITH_HAIL: ['Гроза с градом', 'Thunderstorm with hail']
};
function number(value) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
    var n = Number(value); return isFinite(n) ? n : null;
}
var ICON_ORIGIN = 'https://yastatic.net';
function safeIcon(value) {
    return typeof value === 'string' && value.length <= 300 && value.indexOf('..') < 0 &&
        value.indexOf(ICON_ORIGIN) === 0 &&
        /^\/weather\/[A-Za-z0-9_./+-]+\.png$/.test(value.slice(ICON_ORIGIN.length).replace(/%2b/ig, '+'));
}
function iconCode(value) {
    if (!safeIcon(value)) return null;
    var pathname = value.slice(ICON_ORIGIN.length).replace(/%2b/ig, '+');
    var match = /^\/weather\/i\/icons\/confident\/dark\/(?:24|32|48|64|96|112|128)\/([a-z0-9_+-]{1,48})\.png$/.exec(pathname);
    return match ? match[1] : null;
}
// A short textual forecast remains useful if the icon CDN is unreachable.
function fallbackLabel(value) {
    var code = iconCode(value) || '';
    if (code.indexOf('_ts') >= 0) return ['Гроза','Storm'];
    if (code.indexOf('_ha') >= 0) return ['Град','Hail'];
    if (code.indexOf('_ra_sn') >= 0) return ['Мокрый снег','Sleet'];
    if (code.indexOf('sn') >= 0) return ['Снег','Snow'];
    if (code.indexOf('ra') >= 0) return ['Дождь','Rain'];
    if (code.indexOf('skc') === 0) return ['Ясно','Clear'];
    if (code.indexOf('bkn') === 0) return ['Облачно','Cloudy'];
    if (code === 'ovc') return ['Пасмурно','Overcast'];
    if (code.indexOf('fg') === 0) return ['Туман','Fog'];
    return ['—','—'];
}
function iconId(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function normalize(payload, register, now, loc) {
    if (!payload || payload.errors) throw new Error('schema');
    var point = payload.data && payload.data.weatherByPoint;
    var current = point && point.now;
    var edges = point && point.forecast && point.forecast.hours && point.forecast.hours.edges;
    if (!current || number(current.temperature) === null || !Array.isArray(edges)) throw new Error('schema');
    var condition = CONDITIONS[current.condition] || ['Нет описания', 'No description'];
    function localIcon(value) { return safeIcon(value) ? register(value) : ''; }
    var seen = {}, hourly = [];
    edges.slice(0, 72).forEach(function (edge) {
        var h = edge && edge.node, stamp = h && number(h.timestamp), temp = h && number(h.temperature);
        if (stamp !== null && stamp > now - DAY && stamp < now + 3 * DAY && temp !== null && !seen[stamp]) {
            seen[stamp] = true;
            var label = fallbackLabel(h.icon);
            hourly.push({time: stamp, temp_c: temp, icon_url: localIcon(h.icon),
                short_ru: label[0], short_en: label[1]});
        }
    });
    if (!hourly.length) throw new Error('schema');
    hourly.sort(function (a, b) { return a.time - b.time; });
    return {schema_version: 1, ok: true, error_code: null, updated_at: now, stale: false,
        location: publicLocation(loc),
        current: {temp_c: number(current.temperature), feels_like_c: number(current.feelsLike),
            wind_ms: number(current.windSpeed), condition_ru: condition[0], condition_en: condition[1],
            icon_url: localIcon(current.icon)}, hourly: hourly,
        attribution: {text_ru: 'Данные предоставлены сервисом Яндекс Погода',
            text_en: 'Data provided by Yandex Weather', url: 'https://yandex.ru/pogoda'}};
}
function validMeta(m) {
    return m && typeof m.last_attempt === 'number' && isFinite(m.last_attempt) && m.last_attempt >= 0 &&
        Array.isArray(m.attempts) && m.attempts.length <= 1100 && m.attempts.every(function(n) {
            return typeof n === 'number' && isFinite(n) && n > 0;
        });
}
function atomicJson(file, data) {
    var temporary = file + '.new', fd = fs.openSync(temporary, 'w', 384);
    try { fs.writeSync(fd, JSON.stringify(data)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, file);
    // fsync(file) does not make its subsequent directory rename durable.
    // Keep the quota reservation across a power loss before sending a request.
    var directory = fs.openSync(path.dirname(file), 'r');
    try {fs.fsyncSync(directory);} finally {fs.closeSync(directory);}
}
function classify(status) {
    return status === 401 || status === 403 ? 'auth' : status === 429 ? 'rate_limit' : 'network';
}
function request(options, body, maxBytes, callback) {
    var done = false, timer, req;
    function finish(error, result) {
        if (done) return; done = true; clearTimeout(timer); callback(error, result);
    }
    req = https.request(options, function (res) {
        if (res.statusCode !== 200) {transportDiagnostic('HTTP_' + res.statusCode); finish(classify(res.statusCode)); req.abort(); return;}
        var size = 0, chunks = [];
        res.on('data', function (chunk) {
            size += chunk.length;
            if (size > maxBytes) {finish('schema'); req.abort(); return;}
            chunks.push(chunk);
        });
        res.on('error', function () { finish('network'); });
        res.on('end', function () {if (!done) finish(null, Buffer.concat(chunks));});
    });
    req.on('error', function (e) {transportDiagnostic(e.code); finish('network');});
    timer = setTimeout(function () {finish('network'); req.abort();}, 20000);
    req.end(body || undefined);
}
function start(base) {
    base = base || BASE;
    var config = readConfig(base), loc = config.location;
    var scheduleGrid = weatherSchedule.withOffset(loc ? loc.utcOffsetMinutes * 60 : 0);
    var nextAttempt = scheduleGrid.nextAttempt;
    var key = config.key, ca = config.ca, meta, quotaError = false, last = null;
    var lastError = config.error || 'warming_up';
    var placeId = loc ? crypto.createHash('sha256').update(JSON.stringify([loc.lat,loc.lon])).digest('hex') : null;
    var iconMap = {}, iconOrder = [], iconQueue = [], activeIcons = 0;
    var refreshTimer, stopping = false, server;
    var quotaFile = path.join(base, 'quota.json'), cacheFile = path.join(base, 'last-weather.json');
    try {meta = JSON.parse(fs.readFileSync(quotaFile, 'utf8')); if (!validMeta(meta)) throw new Error('quota');}
    catch (e) {
        if (e.code === 'ENOENT') meta = {last_attempt: 0, attempts: []};
        else {quotaError = true; meta = {last_attempt: 0, attempts: []};}
    }
    function register(value) {
        var id = iconId(value);
        if (!iconMap[id]) {
            while (iconOrder.length >= 64) delete iconMap[iconOrder.shift()];
            iconOrder.push(id); iconMap[id] = {url: value, data: null, waiting: [], retry: 0,
                queued: false, loading: false};
        }
        return 'http://127.0.0.1:' + PORT + '/icons/' + id + '.png';
    }
    // A single latest response survives a reboot. Updated only after a scheduled
    // successful fetch; never on page polling. No sensor/history database.
    try {
        var saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        if (!config.error && saved && saved.place_id === placeId && saved.fetched_at > 0 && saved.fetched_at <= Math.floor(Date.now()/1000) + 60) {
            last = normalize(saved.payload, register, saved.fetched_at, loc);
            lastError = null;
        }
    } catch (_) { /* Missing/invalid cache is optional, not an upstream error. */ }
    function dto() {
        var now = Math.floor(Date.now() / 1000), out;
        if (last) {
            out = JSON.parse(JSON.stringify(last));
            out.stale = !!lastError || now - last.updated_at > 2 * HOUR || now < last.updated_at - 60;
            out.error_code = lastError;
            out.refresh_policy={utc_offset_seconds:scheduleGrid.utc_offset_seconds,night_requests:5,day_requests:25,
                night_interval_seconds:4320,day_interval_seconds:2592,
                next_attempt_at:quotaError?null:nextAttempt(meta,now)};
            return out;
        }
        return {schema_version: 1, ok: false, current: null, hourly: [], updated_at: null,
            stale: true, error_code: lastError,
            next_attempt_at: config.error || quotaError ? null : nextAttempt(meta, now),
            location: publicLocation(loc)};
    }
    function schedule(seconds) {
        clearTimeout(refreshTimer);
        if (!stopping) refreshTimer = setTimeout(refresh, Math.max(1, Math.min(seconds, HOUR)) * 1000);
    }
    function refresh() {
        var now = Math.floor(Date.now() / 1000), due;
        if (config.error) return;
        if (quotaError) {lastError = 'budget'; schedule(HOUR); return;}
        due = nextAttempt(meta, now);
        if (due > now) {
            if (!last && lastError === 'warming_up') lastError = 'waiting_slot';
            schedule(due - now); return;
        }
        if (!last) lastError = 'warming_up';
        meta.attempts = meta.attempts.filter(function (t) {return t > now - 31*DAY;});
        meta.attempts.push(now); meta.last_attempt = now;
        try {atomicJson(quotaFile, meta);} catch (_) {quotaError = true; lastError = 'budget'; schedule(HOUR); return;}
        var body = JSON.stringify({query: queryFor(loc)});
        request({hostname: 'api.weather.yandex.ru', port: 443, path: '/graphql/query', method: 'POST',
            ca: ca, rejectUnauthorized: true, agent: false,
            headers: {'X-Yandex-Weather-Key': key, 'Content-Type': 'application/json',
                'Accept': 'application/json', 'Content-Length': Buffer.byteLength(body)}}, body, 524288,
            function (error, bytes) {
                if (!error) {
                    try {
                        var response = JSON.parse(bytes.toString('utf8'));
                        var stamp = Math.floor(Date.now()/1000);
                        var normalized = normalize(response, register, stamp, loc);
                        // Cache only public weather, never request headers or API errors.
                        last = normalized; lastError = null;
                        try {atomicJson(cacheFile, {fetched_at: stamp, place_id:placeId, payload: {data: response.data}});} catch (_) {}
                    } catch (_) {error = 'schema';}
                }
                if (error) lastError = error;
                // No raw exceptions, response bodies, request options or credentials in logs.
                process.stdout.write('weather: ' + (error || 'updated') + '\n');
                var current=Math.floor(Date.now()/1000);
                schedule(Math.max(1,nextAttempt(meta,current)-current));
            });
    }
    function iconResponse(entry, res) {
        if (entry.data) {res.writeHead(200, {'Content-Type': 'image/png', 'Cache-Control':'private, max-age=3600'}); res.end(entry.data); return;}
        if (entry.retry > Date.now()) {res.writeHead(503);res.end();return;}
        if (entry.waiting.length >= 16) {res.writeHead(503);res.end();return;}
        if (!entry.loading && !entry.queued && iconQueue.length >= 32) {res.writeHead(503);res.end();return;}
        entry.waiting.push(res);
        if (entry.loading || entry.queued) return;
        entry.queued = true;
        iconQueue.push(entry);
        drainIcons();
    }
    function drainIcons() {
        while (activeIcons < 4 && iconQueue.length) {
            var entry = iconQueue.shift();
            entry.queued = false;
            entry.waiting = entry.waiting.filter(function (res) {
                return !res.finished && !(res.socket && res.socket.destroyed);
            });
            if (entry.waiting.length) fetchIcon(entry);
        }
    }
    function fetchIcon(entry) {
        entry.loading = true;
        activeIcons++;
        request({hostname: 'yastatic.net', port: 443, path: entry.url.slice(ICON_ORIGIN.length), ca: ca,
            rejectUnauthorized: true, agent: false, method:'GET'}, null, 131072, function(error, bytes) {
            activeIcons--; entry.loading = false;
            if (!error && (bytes.length < 8 || bytes.slice(0,8).toString('hex') !== '89504e470d0a1a0a')) error = 'schema';
            if (!error) entry.data = bytes; else entry.retry = Date.now() + 30000;
            var waiting = entry.waiting; entry.waiting = [];
            waiting.forEach(function(r) {
                if (r.finished || (r.socket && r.socket.destroyed)) return;
                if (error) {r.writeHead(503); r.end();}
                else {r.writeHead(200, {'Content-Type':'image/png', 'Cache-Control':'private, max-age=3600'}); r.end(bytes);}
            });
            drainIcons();
        });
    }
    server = http.createServer(function (req, res) {
        if (req.method !== 'GET') {res.writeHead(405);res.end();return;}
        if (req.url === '/weather') {
            res.writeHead(200, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store'});
            res.end(JSON.stringify(dto())); return;
        }
        var match = /^\/icons\/([a-f0-9]{64})\.png(?:\?retry=[0-9]{1,9})?$/.exec(req.url);
        if (match && iconMap[match[1]]) {iconResponse(iconMap[match[1]], res); return;}
        res.writeHead(404); res.end();
    });
    server.timeout = 25000;
    server.on('error', function(e) {
        process.stderr.write('weather: ' + (e.code === 'EADDRINUSE' ? 'already running' : 'listen failed') + '\n');
        process.exitCode = e.code === 'EADDRINUSE' ? 0 : 2;
    });
    server.listen(PORT, '127.0.0.1', function () {
        fs.writeFileSync('/tmp/cgs1-weather-node.pid', String(process.pid), {mode:384});
        refresh();
    });
    function stop() {
        stopping = true; clearTimeout(refreshTimer); server.close();
        try {
            if (fs.readFileSync('/tmp/cgs1-weather-node.pid','utf8') === String(process.pid)) fs.unlinkSync('/tmp/cgs1-weather-node.pid');
        } catch (_) {}
        process.exit(0);
    }
    process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
module.exports = {normalize:normalize, safeIcon:safeIcon, iconCode:iconCode, nextAttempt:weatherSchedule.nextAttempt,
    validMeta:validMeta, classify:classify, parseLocation:parseLocation, queryFor:queryFor, start:start};
if (require.main === module) start(process.argv[2]);
