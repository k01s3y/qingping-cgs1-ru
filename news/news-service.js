'use strict';
// CGS1, Node 6. Public publisher feeds only; no weather credentials or remote commands.
var fs = require('fs'), path = require('path'), http = require('http'), https = require('https');
var url = require('url'), feeds = require('./feed-parser'), security = require('./security-parser'), cve5=require('./cve5-parser');
var BASE = '/data/custom/cgs1-news', PORT = 8767;
var config=require('./feed-config'),SOURCES=config.defaults;
function sourcesAt(base){return config.load(path.join(base,'feeds.json'),true);}
function createStore(base,clock,sources){
    return require('./history-store').createStore(base,clock,sources||sourcesAt(base));
}
function request(address,ca,limit,callback,redirects,conditional,customHost){
    var parsed,done=false,timer,req;
    function finish(error,data,meta){if(done)return;done=true;clearTimeout(timer);callback(error,data,meta);}
    var allowed=['tass.ru','rssexport.rbc.ru','www.interfax.ru','interfax.ru','www.cisa.gov','services.nvd.nist.gov','vulnerability.circl.lu'];
    try {parsed=config.parseAddress(address);} catch(_){finish('url');return;}
    if(customHost ? parsed.hostname!==customHost : allowed.indexOf(parsed.hostname)<0){finish('url');return;}
    var headers={'User-Agent':'CGS1-News/1.0','Accept':'application/json, application/rss+xml, application/atom+xml, application/xml, text/xml','Accept-Encoding':'identity'};
    function validHeader(v){return typeof v==='string'&&v.length<=256&&!/[^\x20-\x7e]/.test(v);}
    if(conditional&&validHeader(conditional.etag))headers['If-None-Match']=conditional.etag;
    if(conditional&&validHeader(conditional.last_modified))headers['If-Modified-Since']=conditional.last_modified;
    var options={hostname:parsed.hostname,path:parsed.path,method:'GET',ca:ca,rejectUnauthorized:true,agent:false,headers:headers};
    if(customHost){options.lookup=config.lookupPublic;options.family=4;}
    function receive(res){
        res.on('error',function(){finish('network');});
        if(done){res.resume();return;}
        var validators={};
        if(validHeader(res.headers.etag))validators.etag=res.headers.etag;
        if(validHeader(res.headers['last-modified']))validators.last_modified=res.headers['last-modified'];
        if([301,302,307,308].indexOf(res.statusCode)>=0 && res.headers.location && (redirects||0)<2){
            var next;
            try {next=url.resolve(address,res.headers.location);} catch(_){finish('url');req.abort();return;}
            clearTimeout(timer);done=true;req.abort();
            request(next,ca,limit,callback,(redirects||0)+1,null,customHost);return;
        }
        if(res.statusCode===304&&conditional){res.resume();finish(null,null,{not_modified:true,validators:conditional});return;}
        if(res.statusCode!==200){
            var retry=+res.headers['retry-after'];
            if(!isFinite(retry))retry=(Date.parse(res.headers['retry-after'])-Date.now())/1000;
            finish(res.statusCode===429?'rate_limit':'http_'+res.statusCode,null,{retry_after_seconds:isFinite(retry)?Math.max(0,Math.min(86400,retry)):0});req.abort();return;
        }
        if(res.headers['content-encoding'] && res.headers['content-encoding']!=='identity'){finish('encoding');req.abort();return;}
        var chunks=[],bytes=0;
        res.on('data',function(chunk){bytes+=chunk.length;if(bytes>limit){finish('response_size');req.abort();return;}chunks.push(chunk);});
        res.on('end',function(){if(!done)finish(null,Buffer.concat(chunks).toString('utf8'),{validators:validators});});
    }
    try {
        req=https.request(options,receive);
        req.on('error',function(){finish('network');});
        timer=setTimeout(function(){finish('timeout');req.abort();},25000);
        req.end();
    } catch(_){finish('network');}
}
function nvdUrl(start,end,index,count){
    return 'https://services.nvd.nist.gov/rest/json/cves/2.0?pubStartDate='+encodeURIComponent(new Date(start*1000).toISOString())+
        '&pubEndDate='+encodeURIComponent(new Date(end*1000).toISOString())+'&resultsPerPage='+count+'&startIndex='+index;
}
function fetchSource(s,ca,now,callback,transport,conditional){
    transport=transport||request;
    if(s.id==='nvd'){
        function fallback(reason){
            transport('https://vulnerability.circl.lu/api/vulnerability/last/cvelistv5/60',ca,1048576,function(error,data){
                if(error){callback(reason);return;}
                try{callback(null,cve5.parse(JSON.parse(data),now),{provider:'circl',fallback_reason:reason,shown_limit:30,truncated:true});}
                catch(_){callback(reason);}
            });
        }
        // Fixed 48h window; NVD sorts ascending. Fetch the last page, not the first 100 oldest entries.
        var start=now-48*3600;
        transport(nvdUrl(start,now,0,100),ca,s.limit,function(err,data){
            if(err){fallback(err);return;}
            var payload,total;
            try{payload=JSON.parse(data);total=payload.totalResults;if(typeof total!=='number'||total<0||total>100000)throw new Error();}
            catch(_){fallback('schema');return;}
            var meta={provider:'nvd',window_start:start,window_end:now,total_results:total,shown_limit:100,truncated:total>100};
            if(total<=100){try{callback(null,security.parseNvd(payload,now),meta);}catch(_){fallback('schema');}return;}
            setTimeout(function(){
                transport(nvdUrl(start,now,Math.max(0,total-100),100),ca,s.limit,function(e,body){
                    if(e){fallback(e);return;}
                    try{callback(null,security.parseNvd(JSON.parse(body),now),meta);}catch(_){fallback('schema');}
                });
            },6500);
        });return;
    }
    transport(s.url,ca,s.limit,function(err,data,meta){
        if(err){callback(err,null,meta);return;}
        if(meta&&meta.not_modified){callback(null,null,meta);return;}
        var items;
        try{items=s.id==='cisa-kev'?security.parseKev(JSON.parse(data),now):feeds.parseFeed(data,s,now);}
        catch(_){callback('schema');return;}
        callback(null,items,meta||{});
    },0,conditional,s.custom?url.parse(s.url).hostname:null);
}
function selectDue(state,now,sources){return (sources||SOURCES).filter(function(s){return state[s.id].next_attempt<=now;}).sort(function(a,b){return state[a.id].next_attempt-state[b.id].next_attempt;})[0];}
function start(base,options){
    base=base||BASE;options=options||{};
    var sources,ca,server,busy=false,stopping=false,timer;
    try{sources=sourcesAt(base);}catch(_){process.stderr.write('news: invalid feed configuration\n');process.exitCode=2;return;}
    var store=createStore(base,null,sources);
    try{ca=fs.readFileSync(path.join(base,'cacert.pem'));}catch(_){process.stderr.write('news: missing CA bundle\n');process.exitCode=2;return;}
    function json(res,status,body){var bytes=JSON.stringify(body);res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Content-Length':Buffer.byteLength(bytes)});res.end(bytes);}
    server=http.createServer(function(req,res){
        var u=url.parse(req.url,true);
        if(req.method==='GET' && u.pathname==='/news'){
            if(['general','security'].indexOf(u.query.channel)<0){json(res,400,{ok:false});return;}
            json(res,200,store.news(u.query.channel,{offset:u.query.offset,limit:u.query.limit}));return;
        }
        if(req.method==='GET' && u.pathname==='/item'){var item=store.item(u.query.id);json(res,item?200:404,{ok:!!item,item:item,error_code:item?null:'not_found'});return;}
        if(req.method==='GET' && u.pathname==='/banner'){json(res,200,store.banner());return;}
        if(req.method==='GET' && u.pathname==='/banner/status'){json(res,200,store.bannerStatus());return;}
        if(req.method==='GET' && u.pathname==='/settings'){json(res,200,store.settings());return;}
        if(req.method==='POST' && ['/settings','/banner/test','/banner/ack'].indexOf(u.pathname)>=0){
            var size=0,chunks=[],oversize=false;
            req.on('data',function(c){size+=c.length;if(size>1024){oversize=true;return;}chunks.push(c);});
            req.on('end',function(){
                if(oversize){json(res,413,{ok:false});return;}
                try{
                    var v=JSON.parse(Buffer.concat(chunks).toString('utf8'));
                    if(!v||typeof v!=='object'||Array.isArray(v)){json(res,400,{ok:false});return;}
                    if(u.pathname==='/banner/test'){
                        var result=store.testBanner(v.channel);json(res,result.ok?200:result.error_code==='no_articles'?409:400,result);return;
                    }
                    if(u.pathname==='/banner/ack'){var accepted=store.ackBanner(v.seq);json(res,accepted?200:400,{ok:accepted});return;}
                    if(!store.setSettings(v)){json(res,400,{ok:false});return;}
                }
                catch(_){json(res,400,{ok:false});return;}
                json(res,200,store.settings());
            });return;
        }
        json(res,404,{ok:false});
    });
    server.timeout=10000;
    server.on('error',function(){process.stderr.write('news: listener unavailable\n');process.exitCode=2;clearTimeout(timer);});
    function tick(){
        if(stopping)return;
        try{store.flush(false);}catch(_){}
        if(!busy){
            var now=Math.floor(Date.now()/1000),due=selectDue(store.state,now,sources);
            if(due){
                try{store.reserve(due);}catch(_){store.state[due.id].error='storage';timer=setTimeout(tick,60000);return;}
                busy=true;fetchSource(due,ca,now,function(error,items,meta){
                    store.complete(due,items,error,meta);busy=false;
                    process.stdout.write('news: '+(due.custom?'custom':due.id)+' '+(error||'updated')+'\n');
                },null,store.state[due.id].initialized?store.state[due.id].validators:null);
            }
        }
        timer=setTimeout(tick,5000);
    }
    server.listen(options.port||PORT,'127.0.0.1',function(){if(!options.offline)tick();});
    function stop(){stopping=true;clearTimeout(timer);store.flush(true);server.close();}
    process.on('SIGTERM',function(){stop();process.exit(0);});
    return {store:store,server:server,stop:stop};
}
module.exports={SOURCES:SOURCES,createStore:createStore,fetchSource:fetchSource,nvdUrl:nvdUrl,start:start,selectDue:selectDue};
if(require.main===module)start(process.argv[2]||BASE);
