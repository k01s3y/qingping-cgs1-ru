'use strict';
var assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),http=require('http');
var api=require('./news-service'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'cgs1-news-test-'));
var now=1794675000,clock=function(){return now;},store=api.createStore(dir,clock);
var tass=api.SOURCES[0],rbc=api.SOURCES[1],nvd=api.SOURCES[3];
function item(id,channel,time){return {id:id,title:'Test '+id,channel:channel||'general',published_at:time||now,source:'Fixture',body:'Text',summary:'Text',text_kind:'summary'};}
store.reserve(tass);store.complete(tass,[item('old')],null);
assert.strictEqual(store.banner().item,null,'Initial cache must not produce historic banners');
store.reserve(tass);store.complete(tass,[item('new'),item('old')],null);
assert.strictEqual(store.banner().item.id,'new');
store.complete(tass,[item('newer'),item('new')],null);
assert.strictEqual(store.banner().item,null,'Rate limit must suppress repeated polls');
now+=60;assert.strictEqual(store.banner().item.id,'newer');
store.complete(tass,[],'network');
assert.strictEqual(store.news('general').items.length,3,'Keep accumulated history on failure');
assert.strictEqual(store.news('general').stale,true);
var before=fs.readFileSync(path.join(dir,'tass.json'),'utf8');
for(var i=0;i<10;i++)store.news('general');
assert.strictEqual(fs.readFileSync(path.join(dir,'tass.json'),'utf8'),before,'UI polling never writes cache');
store.flush(true);store=api.createStore(dir,clock);store.complete(tass,[item('newer'),item('new')],null);
assert.strictEqual(store.banner().item,null,'Reboot must not replay seen headlines');
store.complete(rbc,[item('rbc-first')],null);
store.complete(rbc,[item('rbc-next')],null);
assert.strictEqual(store.setSettings({banner_channel:'security'}),true);
assert.strictEqual(store.banner().item,null,'Topic switch clears pending other-topic banners');
store.complete(nvd,[item('nvd-old','security')],null);
store.complete(nvd,[item('nvd-new','security')],null);
assert.strictEqual(store.banner().item.id,'nvd-new');
assert.strictEqual(store.item('nvd-new').channel,'security');
assert.strictEqual(store.item('missing'),null);
assert.strictEqual(store.setSettings({banner_channel:'https://evil.test'}),false);
assert.strictEqual(store.settings().banner_channel,'security');
assert.strictEqual(api.createStore(dir,clock).settings().banner_channel,'security');
store.setSettings({banner_channel:'off'});now+=60;
store.complete(nvd,[item('nvd-after-off','security')],null);assert.strictEqual(store.banner().item,null);
store.setSettings({banner_channel:'general'});
store.complete(tass,[item('ancient','general',now-90000)],null);assert.strictEqual(store.banner().item,null);
store.complete(tass,[item('expire')],null);now+=1801;assert.strictEqual(store.banner().item,null);
var saved=JSON.parse(fs.readFileSync(path.join(dir,'tass.json'),'utf8'));saved.next_attempt=now+999999;
fs.writeFileSync(path.join(dir,'tass.json'),JSON.stringify(saved));
assert(api.createStore(dir,clock).state.tass.next_attempt<=now+tass.interval,'Clock correction bounds next poll');
assert(api.nvdUrl(now-86400,now,100,100).indexOf('startIndex=100')>0);
assert(api.nvdUrl(now-86400,now,100,100).indexOf('pubEndDate=')>0);
var transportCalls=0;
api.fetchSource(nvd,Buffer.from('fixture'),now,function(error,items,meta){
    assert.strictEqual(error,null);assert.strictEqual(items.length,0);assert.strictEqual(meta.total_results,0);
},function(address,ca,limit,callback){transportCalls++;assert(address.indexOf('resultsPerPage=100')>0);callback(null,'{"totalResults":0,"vulnerabilities":[]}');});
assert.strictEqual(transportCalls,1);
var cveFixture=[{cveMetadata:{cveId:'CVE-2026-999999',state:'PUBLISHED',datePublished:new Date(now*1000).toISOString()},containers:{cna:{descriptions:[{lang:'en',value:'A new issue'}],metrics:[{cvssV3_1:{baseScore:9.8,baseSeverity:'CRITICAL'}}]}}}];
var fallbackCalls=0;
api.fetchSource(nvd,Buffer.from('fixture'),now,function(error,items,meta){
    assert.strictEqual(error,null);assert.strictEqual(items.length,1);assert.strictEqual(items[0].severity,'critical');
    assert.strictEqual(items[0].source_id,'cve-circl');assert.strictEqual(meta.provider,'circl');
    assert(items[0].body.indexOf('NVD')<0,'Fallback must not claim to be NVD');
},function(address,ca,limit,callback){fallbackCalls++;if(address.indexOf('nvd.nist')>=0)callback('http_503');else callback(null,JSON.stringify(cveFixture));});
assert.strictEqual(fallbackCalls,2);
var cve5=require('./cve5-parser');
var future=JSON.parse(JSON.stringify(cveFixture));future[0].cveMetadata.datePublished=new Date((now+86400)*1000).toISOString();
assert.deepStrictEqual(cve5.parse(future,now),[]);
cveFixture[0].cveMetadata.state='REJECTED';assert.deepStrictEqual(cve5.parse(cveFixture,now),[]);
api.fetchSource(tass,Buffer.from('fixture'),now,function(error){assert.strictEqual(error,'schema');},function(a,c,l,cb){cb(null,'<!DOCTYPE x><rss/>');});
// Offline HTTP integration: exact API behavior, persistence and no external requests.
fs.writeFileSync(path.join(dir,'cacert.pem'),'fixture');
var service=api.start(dir,{port:18767,offline:true});
function get(route,method,body){return new Promise(function(resolve,reject){
    var req=http.request({hostname:'127.0.0.1',port:18767,path:route,method:method||'GET',headers:{'Content-Type':'application/json'}},function(res){
        var text='';res.on('data',function(c){text+=c;});res.on('end',function(){resolve({status:res.statusCode,data:JSON.parse(text)});});
    });req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
});}
service.server.on('listening',function(){
    get('/settings').then(function(r){assert.strictEqual(r.status,200);return get('/settings','POST',{banner_channel:'off'});})
    .then(function(r){assert.strictEqual(r.data.banner_channel,'off');return get('/news?channel=bad');})
    .then(function(r){assert.strictEqual(r.status,400);return get('/news?channel=security');})
    .then(function(r){assert(Array.isArray(r.data.sources));assert(Array.isArray(r.data.items));return get('/settings','POST',{banner_channel:'bad'});})
    .then(function(r){assert.strictEqual(r.status,400);return get('/item?id=missing');})
    .then(function(r){assert.strictEqual(r.status,404);return get('/banner');})
    .then(function(r){assert.strictEqual(r.data.item,null);service.stop();cleanup();console.log('PASS news service: cache, restart, stale data, topic, banners, pacing, expiry, API; no upstream calls.');})
    .catch(function(e){service.stop();cleanup();console.error(e.stack);process.exitCode=1;});
});
function cleanup(){fs.readdirSync(dir).forEach(function(name){fs.unlinkSync(path.join(dir,name));});fs.rmdirSync(dir);}
