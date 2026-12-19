'use strict';
var assert = require('assert'), weather = require('./weather-service');
var now = Date.UTC(2026, 0, 1) / 1000;
var loc = {city:'Demo', lat:-12.25, lon:45.75, utcOffsetMinutes:-210};
var fixture = {data:{weatherByPoint:{now:{temperature:7,feelsLike:1,windSpeed:7.1,condition:'OVERCAST',
    icon:'https://yastatic.net/weather/i/icons/confident/dark/64/ovc.png'},
    forecast:{hours:{edges:[{node:{timestamp:String(now),temperature:7,icon:'https://yastatic.net/weather/i/icons/confident/dark/64/ovc_ra.png'}},
        {node:{timestamp:String(now+3600),temperature:0}},
        {node:{timestamp:String(now),temperature:99}},
        {node:{timestamp:'oops',temperature:4}}, {node:{timestamp:String(now+7200),temperature:null}}]}}}}};
var calls = [];
var dto = weather.normalize(fixture, function(u) {calls.push(u); return 'LOCAL';}, now, loc);
assert.strictEqual(dto.location.name_en, 'Demo');
assert.strictEqual(dto.location.utc_offset_seconds, -12600);
assert.strictEqual(dto.location.lat, undefined);
assert.strictEqual(dto.location.lon, undefined);
assert(weather.queryFor(loc).indexOf('lat: -12.25, lon: 45.75') >= 0);
assert(weather.queryFor(loc).indexOf('Demo') < 0);
assert(weather.queryFor(loc).indexOf('hours(first: 48)') >= 0);
[null, {}, {lat:91}, {lon:-181}, {lat:NaN}, {lon:'1'}, {city:' '}, {city:'<img>'},
 {utcOffsetMinutes: 0.1}, {utcOffsetMinutes:841}, {utcOffsetMinutes:-721}].forEach(function(bad) {
    var item = bad && Object.keys(bad).length ? Object.assign({}, loc, bad) : bad;
    assert.throws(function(){weather.queryFor(item);}, /location/);
});
assert.strictEqual(dto.current.temp_c,7);
assert.strictEqual(dto.current.condition_ru,'Пасмурно');
assert.strictEqual(dto.hourly.length,2);
assert.strictEqual(dto.hourly[0].time,now);
assert.strictEqual(dto.hourly[1].temp_c,0);
assert.strictEqual(dto.current.icon_url,'LOCAL');
assert.strictEqual(calls.length,2);
assert.strictEqual(dto.hourly[0].short_ru,'Дождь');
assert.throws(function(){weather.normalize({errors:[{message:'secret'}]},function(){},now);}, /schema/);
fixture.data.weatherByPoint.now.temperature = null;
assert.throws(function(){weather.normalize(fixture,function(){},now);},/schema/);
assert.strictEqual(weather.safeIcon('https://yastatic.net/weather/i/ovc.png'),true);
assert.strictEqual(weather.iconCode('https://yastatic.net/weather/i/icons/confident/dark/64/ovc.png'),'ovc');
assert.strictEqual(weather.iconCode('https://yastatic.net/weather/i/icons/confident/dark/128/ovc_+ra.png'),'ovc_+ra');
assert.strictEqual(weather.iconCode('https://yastatic.net/weather/i/icons/confident/dark/64/ovc_%2Bra.png'),'ovc_+ra');
assert.strictEqual(weather.iconCode('https://yastatic.net/weather/i/icons/confident/light/64/ovc.png'),null);
assert.strictEqual(weather.iconCode('https://yastatic.net/weather/i/icons/confident/dark/64/%2fkey.png'),null);
assert.strictEqual(weather.iconCode('https://yastatic.net/weather/i/icons/confident/dark/64/../key.png'),null);
assert.strictEqual(weather.iconCode('https://outside.invalid/weather/i/icons/confident/dark/64/ovc.png'),null);
['http://yastatic.net/weather/i/ovc.png','https://evil.test/weather/ovc.png',
 'https://yastatic.net.evil.test/weather/ovc.png','https://key@yastatic.net/weather/ovc.png',
 'https://yastatic.net/weather/../secret.png','https://yastatic.net/weather/ovc.png?key=secret',
 'file:///etc/passwd','https://yastatic.net:443/weather/ovc.png'].forEach(function(u){assert.strictEqual(weather.safeIcon(u),false,u);});
assert(weather.nextAttempt({last_attempt:now,attempts:[now]},now)>now);
assert.strictEqual(weather.nextAttempt({last_attempt:0,attempts:[]},now),now);
assert(weather.nextAttempt({last_attempt:now,attempts:[now]},now-100)>now);
var daily=[]; for(var i=0;i<30;i++) daily.push(now-10000-i);
assert(weather.nextAttempt({last_attempt:0,attempts:daily},now)>now+70000);
var monthly=[]; for(var j=0;j<1000;j++) monthly.push(now-2*86400-j);
assert(weather.nextAttempt({last_attempt:0,attempts:monthly},now)>now+28*86400);
assert.strictEqual(weather.validMeta({last_attempt:0,attempts:[]}),true);
assert.strictEqual(weather.validMeta({last_attempt:0,attempts:['secret']}),false);
assert.strictEqual(weather.classify(401),'auth');
assert.strictEqual(weather.classify(403),'auth');
assert.strictEqual(weather.classify(429),'rate_limit');
assert.strictEqual(weather.classify(500),'network');
process.stdout.write('PASS: normalization, missing data, deduplication, icon allowlist, restart/daily/monthly budgets, error classes\n');
