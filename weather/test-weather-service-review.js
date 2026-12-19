'use strict';
// Isolated regression tests: fake fs/HTTPS/HTTP/timers, no key/device/network I/O.
var assert = require('assert'), fs = require('fs'), path = require('path');
var vm = require('vm'), EventEmitter = require('events').EventEmitter;
var crypto = require('crypto');
var source = fs.readFileSync(path.join(__dirname, 'weather-service.js'), 'utf8');
var now = Math.floor(Date.now() / 1000), ops = [], requests = [], timers = [], nextFd = 10;
var route, errorLogs = [], outLogs = [];
var icons = [], edges = [];
for (var i = 0; i < 7; i++) {
    icons.push('https://yastatic.net/weather/i/icons/fixture-' + i + '.png');
    edges.push({node:{timestamp:String(now + i * 3600),temperature:i,icon:icons[i]}});
}
var fixture = {data:{weatherByPoint:{now:{temperature:4,feelsLike:2,windSpeed:3,
    condition:'CLOUDY',icon:icons[0]},forecast:{hours:{edges:edges}}}}};
var mode = 'normal';
var loc = {city:'Demo',lat:-12.25,lon:45.75,utcOffsetMinutes:-210};
var placeId = crypto.createHash('sha256').update(JSON.stringify([loc.lat,loc.lon])).digest('hex');
var mockFs = {
    readFileSync:function(file) {
        if (/\/key$/.test(file)) {
            if (mode === 'absent') throw new Error('missing');
            if (mode === 'invalid') return 'invalid\nheader';
            return 'test-only';
        }
        if (/\/location\.json$/.test(file)) {
            if (mode === 'missing-place') throw new Error('missing');
            if (mode === 'moved') return JSON.stringify(Object.assign({},loc,{lat:12}));
            return JSON.stringify(loc);
        }
        if (/\/cacert.pem$/.test(file)) return Buffer.from(mode === 'missing-ca' ? '' : 'fixture-ca-not-used');
        if (/\/quota.json$/.test(file)) return JSON.stringify(mode === 'fresh' ? {last_attempt:0,attempts:[]} : {last_attempt:now,attempts:[now]});
        if (/\/last-weather.json$/.test(file)) return JSON.stringify({fetched_at:now,payload:fixture,place_id:placeId});
        throw new Error('Unexpected fixture read: ' + file);
    },
    openSync:function(file, mode) {var fd=nextFd++;ops.push(['open',file,mode,fd]);return fd;},
    writeSync:function(fd, content) {ops.push(['write',fd,content]);return Buffer.byteLength(content);},
    fsyncSync:function(fd) {ops.push(['fsync',fd]);},
    closeSync:function(fd) {ops.push(['close',fd]);},
    renameSync:function(a,b) {ops.push(['rename',a,b]);},
    writeFileSync:function(file) {ops.push(['writeFile',file]);},
    unlinkSync:function(file) {ops.push(['unlink',file]);}
};
var mockHttps = {request:function(options, responseCallback) {
    var req = new EventEmitter();
    req.options = options;
    req.respond = responseCallback;
    req.aborted = false;
    req.complete = false;
    req.end = function(body) {req.body = body;};
    req.abort = function() {req.aborted=true;req.emit('error',new Error('fixture abort'));};
    requests.push(req);
    return req;
}};
var mockHttp = {createServer:function(handler) {
    route = handler;
    var server = new EventEmitter();
    server.listen = function(port, host, cb) {
        assert.strictEqual(port,8766);assert.strictEqual(host,'127.0.0.1');cb();
    };
    server.close = function() {};
    return server;
}};
var mockProcess = new EventEmitter();
mockProcess.pid = 123;
mockProcess.stdout = {write:function(s) {outLogs.push(s);}};
mockProcess.stderr = {write:function(s) {errorLogs.push(s);}};
mockProcess.exit = function() {};
var sandbox = {
    module:{exports:{}},Buffer:Buffer,process:mockProcess,
    Date:{now:function(){return now*1000;}},
    require:function(name) {
        if(name==='fs')return mockFs;
        if(name==='http')return mockHttp;
        if(name==='https')return mockHttps;
        if(name==='path')return path.posix;
        return require(name);
    },
    setTimeout:function(fn,delay) {var timer={fn:fn,delay:delay,cleared:false};timers.push(timer);return timer;},
    clearTimeout:function(timer) {if(timer)timer.cleared=true;}
};
vm.runInNewContext(source + '\nmodule.exports.testRequest=request;module.exports.testAtomicJson=atomicJson;',sandbox);
var service = sandbox.module.exports;
service.start('/fixture');
assert.strictEqual(requests.length,0,'A restart within the reserved schedule slot must not fetch');

function response() {
    var res = new EventEmitter();
    res.finished=false;res.socket={destroyed:false};
    res.writeHead=function(status,headers) {res.status=status;res.headers=headers;};
    res.end=function(body) {res.finished=true;res.body=body;};
    return res;
}
function getIcon(index) {
    var res=response(), id=crypto.createHash('sha256').update(icons[index]).digest('hex');
    route({method:'GET',url:'/icons/'+id+'.png'},res);
    return res;
}
var clients=[];
for(i=0;i<7;i++)clients.push(getIcon(i));
assert.strictEqual(requests.length,4,'At most four icon downloads may run together');
assert.strictEqual(clients[4].finished,false,'Fifth unique icon must queue instead of returning 503');
var duplicate=getIcon(0);
assert.strictEqual(duplicate.finished,false,'A duplicate active icon must coalesce at full concurrency');
assert.strictEqual(requests.length,4);
var png = Buffer.from('89504e470d0a1a0a00000000','hex');
function complete(req, status, data) {
    req.complete=true;
    var res=new EventEmitter();res.statusCode=status;
    req.respond(res);
    if(status===200) {res.emit('data',data);res.emit('end');}
}
complete(requests[0],200,png);
assert.strictEqual(requests.length,5,'A freed slot must immediately start a queued icon');
for(i=1;i<requests.length;i++) if(!requests[i].complete)complete(requests[i],200,png);
assert.strictEqual(requests.length,7,'Each distinct icon must fetch once');
clients.concat([duplicate]).forEach(function(res) {
    assert.strictEqual(res.status,200);assert.strictEqual(res.body.toString('hex'),png.toString('hex'));
});
assert.strictEqual(getIcon(0).status,200);
assert.strictEqual(requests.length,7,'Cached icons must not refetch');

var beforePolls=ops.length;
for(i=0;i<3;i++) {
    var poll=response();route({method:'GET',url:'/weather'},poll);
    var dto=JSON.parse(poll.body);
    assert.strictEqual(dto.ok,true);assert.strictEqual(dto.updated_at,now);
    assert.strictEqual(poll.body.indexOf('test-only'),-1);
    assert.strictEqual(dto.location.utc_offset_seconds,-12600);
}
assert.strictEqual(ops.length,beforePolls,'UI polling must never write quota or latest-weather files');

var calls=0, code;
service.testRequest({hostname:'fixture.invalid'},null,100,function(error) {calls++;code=error;});
var rejected=requests[requests.length-1];
complete(rejected,429);
assert.strictEqual(code,'rate_limit');
assert.strictEqual(calls,1,'Abort error must not invoke the callback twice');
assert.strictEqual(rejected.aborted,true,'Non-200 body must not remain open after its timer is cleared');
assert.strictEqual(timers[timers.length-1].cleared,true);

var atomicStart=ops.length;
service.testAtomicJson('/fixture/quota.json',{last_attempt:now,attempts:[now]});
var atomic=ops.slice(atomicStart), directory=atomic.filter(function(op){return op[0]==='open'&&op[2]==='r';})[0];
assert(directory,'Atomic replacement must open its containing directory');
assert.strictEqual(directory[1],'/fixture');
var renameIndex=atomic.map(function(op){return op[0];}).indexOf('rename');
var directoryIndex=atomic.indexOf(directory);
assert(directoryIndex>renameIndex,'Directory must be flushed after the rename');
assert(atomic.some(function(op){return op[0]==='fsync'&&op[1]===directory[3];}));
assert(atomic.some(function(op){return op[0]==='close'&&op[1]===directory[3];}));
assert.deepStrictEqual(errorLogs,['weather: transport HTTP_429\n']);
process.stdout.write('PASS: seven queued icons, active-icon coalescing, cache reuse, restart/poll persistence, non-200 abort, directory fsync\n');

function probe(variant) {
    mode = variant;
    service.start('/fixture');
    var poll = response();
    route({method:'GET',url:'/weather'},poll);
    assert.strictEqual(poll.status,200);
    assert.strictEqual(poll.body.indexOf('test-only'),-1);
    return JSON.parse(poll.body);
}
var beforeConfig = requests.length;
var writes = ops.length;
[['absent','setup_key'],['invalid','setup_key'],['missing-place','setup_location'],
 ['missing-ca','setup_ca'],['moved','waiting_slot']].forEach(function(pair) {
    var state = probe(pair[0]);
    assert.strictEqual(state.ok,false,'must not display cached weather from another place or without credentials');
    assert.strictEqual(state.error_code,pair[1]);
});
assert.strictEqual(requests.length,beforeConfig,'unconfigured/reserved slots cannot issue requests');
assert.strictEqual(ops.slice(writes).filter(function(op){return op[0] !== 'writeFile';}).length,0);
probe('fresh');
assert.strictEqual(requests.length,beforeConfig+1);
var fresh = requests[requests.length-1];
assert.strictEqual(fresh.options.hostname,'api.weather.yandex.ru');
assert.strictEqual(fresh.options.rejectUnauthorized,true);
assert.strictEqual(fresh.options.headers['X-Yandex-Weather-Key'],'test-only');
assert(fresh.body.indexOf('lat: -12.25, lon: 45.75') >= 0);
assert.strictEqual(fresh.body.indexOf('test-only'),-1);
assert.strictEqual(fresh.body.indexOf('Demo'),-1);
complete(fresh,200,Buffer.from(JSON.stringify(fixture)));
var reply = response(); route({method:'GET',url:'/weather'}, reply);
assert.strictEqual(JSON.parse(reply.body).ok,true);
assert.strictEqual(JSON.stringify([ops,errorLogs,outLogs,reply.body]).indexOf('test-only'),-1);
assert.strictEqual(requests[0].options.headers,undefined,'CDN requests must not send the API header');
process.stdout.write('PASS: independent setup states, cache invalidation, key isolation, dynamic GraphQL query and TLS\n');
