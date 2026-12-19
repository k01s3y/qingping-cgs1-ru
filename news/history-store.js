'use strict';
// Bounded 48-hour archive. Small polling metadata is separate from article text.
var fs=require('fs'),path=require('path');
var RETENTION=48*3600, MAX_ITEMS=2000, CHECKPOINT=600;
function atomicJson(file,value){
    var fd=fs.openSync(file+'.new','w',384);
    try{fs.writeSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    fs.renameSync(file+'.new',file);
    if(process.platform==='win32')return; // Windows test hosts cannot fsync directories.
    fd=fs.openSync(path.dirname(file),'r');
    try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function readJson(file,limit){if(fs.statSync(file).size>limit)throw new Error('cache_size');return JSON.parse(fs.readFileSync(file,'utf8'));}
function stamp(i){return typeof i.published_at==='number'&&isFinite(i.published_at)?i.published_at:i.first_seen_at||0;}
function sorted(items){return items.sort(function(a,b){return stamp(b)-stamp(a)||a.id.localeCompare(b.id);});}
function validSettings(s){return s&&['general','security','all','off'].indexOf(s.banner_channel)>=0;}
function createStore(base,clock,sources){
    clock=clock||function(){return Math.floor(Date.now()/1000);};
    var state={},queue=[],seq=clock()*1000,lastBanner=0,delivered=[],settings={banner_channel:'all'};
    var testPending=null,lastPoll=0,lastDelivery=null,lastShown=null;
    var dirty={},lastFlush={},ready={},poll={},nextExpiry={};
    function acceptsBanner(channel){return settings.banner_channel==='all'||settings.banner_channel===channel;}
    try{var prefs=readJson(path.join(base,'settings.json'),4096);if(validSettings(prefs))settings={banner_channel:prefs.banner_channel};}catch(_){}
    try{poll=readJson(path.join(base,'poll-state.json'),65536);}catch(_){}
    function validItem(i,s){return i&&typeof i.id==='string'&&i.id.length<=128&&typeof i.title==='string'&&i.title.length<=240&&i.channel===s.channel&&(!i.body||typeof i.body==='string'&&i.body.length<=16000);}
    function prune(s,force){
        var e=state[s.id],now=clock(),bytes=0,capped=false;
        if(!force&&nextExpiry[s.id]&&now<nextExpiry[s.id])return;
        var kept=sorted(e.items.slice()).filter(function(i){
            var t=stamp(i);if(!t||t<now-RETENTION||t>now+300)return false;
            return true;
        });
        var count=0;
        kept=kept.filter(function(i){
            var size=Buffer.byteLength(JSON.stringify(i),'utf8')+1;
            if(count>=MAX_ITEMS||bytes+size>s.archive_bytes){capped=true;return false;}
            count++;bytes+=size;return true;
        });
        if(kept.length!==e.items.length){e.items=kept;dirty[s.id]=true;}
        if(capped){e.truncated_at=now;dirty[s.id]=true;}
        e.archive_bytes=bytes;
        nextExpiry[s.id]=kept.length?Math.min.apply(null,kept.map(function(i){return stamp(i)+RETENTION+1;})):now+60;
    }
    sources.forEach(function(s){
        var e={items:[],seen:[],initialized:false,updated_at:null,next_attempt:0,error:'warming_up',meta:{},validators:{},history_started_at:clock()};
        try{
            var old=readJson(path.join(base,s.id+'.json'),s.archive_bytes+1048576);
            if(old&&Array.isArray(old.items)&&old.items.length<=MAX_ITEMS&&old.items.every(function(i){return validItem(i,s);})&&Array.isArray(old.seen)&&old.seen.length<=4096){
                e=old;e.validators=e.validators||{};e.meta=e.meta||{};e.history_started_at=e.history_started_at||e.updated_at||clock();
                e.items.forEach(function(i){
                    if(!i.first_seen_at){i.first_seen_at=e.updated_at||clock();dirty[s.id]=true;}
                    if(s.custom&&i.source!==s.name){i.source=s.name;dirty[s.id]=true;}
                });
            }
        }catch(_){}
        var p=poll[s.id];
        if(p&&typeof p.next_attempt==='number'&&isFinite(p.next_attempt)){
            e.next_attempt=p.next_attempt;e.updated_at=p.updated_at||e.updated_at;e.error=p.error||null;e.meta=p.meta||e.meta;e.validators=p.validators||e.validators;
            e.failure_count=p.failure_count||0;
        }
        if(typeof e.next_attempt!=='number'||!isFinite(e.next_attempt))e.next_attempt=0;
        // Also migrates the previous 15/60-minute schedule to the new cadence.
        if(!p||p.interval_seconds!==s.interval)e.next_attempt=Math.min(e.next_attempt,(e.updated_at||clock())+s.interval,clock()+s.interval);
        if(e.next_attempt>clock()+86400)e.next_attempt=clock()+s.interval;
        state[s.id]=e;lastFlush[s.id]=clock();ready[s.id]=false;prune(s);
    });
    function savePoll(){
        var out={};sources.forEach(function(s){var e=state[s.id];out[s.id]={next_attempt:e.next_attempt,updated_at:e.updated_at,error:e.error,meta:e.meta,validators:e.validators,failure_count:e.failure_count||0,interval_seconds:s.interval};});
        atomicJson(path.join(base,'poll-state.json'),out);
    }
    function flush(force){
        sources.forEach(function(s){
            prune(s);
            if(dirty[s.id]&&(force||clock()-lastFlush[s.id]>=CHECKPOINT)){
                atomicJson(path.join(base,s.id+'.json'),state[s.id]);dirty[s.id]=false;lastFlush[s.id]=clock();
            }
        });
    }
    function complete(s,items,error,meta){
        var e=state[s.id],now=clock(),first=!e.initialized,changed=false;e.error=error||null;
        if(!error){
            e.failure_count=0;
            if(items!==null){
                var seen={},old={},fresh=[];
                e.seen.forEach(function(id){seen[id]=true;});e.items.forEach(function(i){old[i.id]=i;});
                (items||[]).forEach(function(i){
                    if(!validItem(i,s))return;
                    var previous=old[i.id],candidate={};Object.keys(i).forEach(function(k){candidate[k]=i[k];});
                    candidate.first_seen_at=previous?previous.first_seen_at:now;
                    if(stamp(candidate)<now-RETENTION||stamp(candidate)>now+300)return;
                    if(!seen[i.id]){e.seen.push(i.id);seen[i.id]=true;dirty[s.id]=true;
                        if(candidate.published_at&&candidate.published_at>=now-86400)fresh.push(candidate);}
                    if(!previous||JSON.stringify(previous)!==JSON.stringify(candidate)){old[i.id]=candidate;dirty[s.id]=true;changed=true;}
                });
                e.seen=e.seen.slice(-4096);e.items=Object.keys(old).map(function(id){return old[id];});
                if(ready[s.id]&&acceptsBanner(s.channel)){
                    sorted(fresh).slice(0,3).forEach(function(i){if(!queue.some(function(q){return q.item.id===i.id;}))queue.push({item:i,queued_at:now});});
                    queue=queue.slice(-10);
                }
                e.meta=meta||{};
            }
            if(meta&&meta.validators)e.validators=meta.validators;
            ready[s.id]=true;e.initialized=true;e.updated_at=now;
        }else{
            // Wi-Fi/DNS often starts after the UI on this device. Retry without
            // leaving a transient boot failure visible for another half hour.
            e.failure_count=Math.min(6,(e.failure_count||0)+1);
            var retry=error==='rate_limit'?s.interval:Math.min(s.interval,60*Math.pow(2,e.failure_count-1));
            if(meta&&typeof meta.retry_after_seconds==='number')retry=Math.max(retry,Math.min(86400,meta.retry_after_seconds));
            e.next_attempt=now+retry;
        }
        prune(s,changed);
        try{savePoll();flush(first);}catch(_){e.error='storage';}
    }
    function all(channel){
        var items=[];sources.forEach(function(s){if(s.channel===channel){prune(s);items=items.concat(state[s.id].items);}});
        var ids={};return sorted(items).filter(function(i){if(ids[i.id])return false;ids[i.id]=true;return true;});
    }
    function headline(i){
        var out={};['id','title','source','source_id','channel','published_at','first_seen_at','text_kind','cves','severity','cvss','kind','exploited'].forEach(function(k){if(i[k]!==undefined)out[k]=i[k];});
        return out;
    }
    function pendingQueue(){
        var now=clock();
        return queue.filter(function(q){return q.queued_at>=now-1800&&stamp(q.item)>=now-RETENTION&&acceptsBanner(q.item.channel);});
    }
    function validTest(){return testPending&&clock()-testPending.at<60&&clock()>=testPending.at&&stamp(testPending.item)>=clock()-RETENTION;}
    function deliver(item,test){
        seq++;delivered.push(item);delivered=delivered.slice(-10);
        lastDelivery={seq:seq,at:clock(),id:item.id,channel:item.channel,test:test};
        return {ok:true,seq:seq,item:headline(item),test:test,duration_ms:test?6000:3000};
    }
    return {
        state:state,flush:flush,
        reserve:function(s){state[s.id].next_attempt=clock()+s.interval;savePoll();},
        complete:complete,
        news:function(channel,options){
            options=options||{};var offset=+options.offset||0,limit=+options.limit||50;
            offset=Math.max(0,Math.floor(offset));limit=Math.max(1,Math.min(50,Math.floor(limit)));
            var items=all(channel),info=[],updated=0,stale=false,truncated=false;
            sources.filter(function(s){return s.channel===channel;}).forEach(function(s){
                var e=state[s.id],ss=!!e.error||!e.updated_at||clock()-e.updated_at>2*s.interval||clock()<e.updated_at-60;
                stale=stale||ss;updated=Math.max(updated,e.updated_at||0);
                truncated=truncated||!!(e.truncated_at&&e.truncated_at>=clock()-RETENTION);
                var meta={};
                Object.keys(e.meta||{}).forEach(function(k){if(k!=='validators')meta[k]=e.meta[k];});
                info.push({id:s.id,name:s.name,updated_at:e.updated_at,error_code:e.error,stale:ss,meta:meta,count:e.items.length,archive_bytes:e.archive_bytes,interval_seconds:s.interval});
            });
            return {schema_version:1,ok:items.length>0,channel:channel,updated_at:updated||null,stale:stale,error_code:stale?'source_unavailable':null,
                items:items.slice(offset,offset+limit).map(headline),total_count:items.length,offset:offset,
                next_offset:offset+limit<items.length?offset+limit:null,retention_hours:48,history_truncated:truncated,sources:info};
        },
        settings:function(){return {banner_channel:settings.banner_channel};},
        setSettings:function(v){if(!validSettings(v))return false;settings={banner_channel:v.banner_channel};atomicJson(path.join(base,'settings.json'),settings);queue=[];return true;},
        testBanner:function(channel){
            if(['general','security'].indexOf(channel)<0)return {ok:false,error_code:'invalid_channel'};
            var items=all(channel);
            if(!items.length)return {ok:false,error_code:'no_articles'};
            // One replaceable test, independent of natural notifications and preferences.
            testPending={item:items[0],at:clock()};
            return {ok:true,channel:channel,queued_at:clock(),expires_at:clock()+60,duration_ms:6000};
        },
        bannerStatus:function(){return {ok:true,banner_channel:settings.banner_channel,queued:pendingQueue().length,
            test_pending:!!validTest(),last_ui_poll_at:lastPoll||null,last_delivery:lastDelivery,last_shown:lastShown};},
        ackBanner:function(value){
            if(!lastDelivery||typeof value!=='number'||value!==lastDelivery.seq)return false;
            if(!lastShown||lastShown.seq!==value)lastShown={seq:value,at:clock(),id:lastDelivery.id,channel:lastDelivery.channel,test:lastDelivery.test};
            return true;
        },
        banner:function(){
            var now=clock();lastPoll=now;
            if(validTest()){var testItem=testPending.item;testPending=null;return deliver(testItem,true);}
            testPending=null;queue=pendingQueue();
            if(!queue.length||(lastBanner&&now-lastBanner<60))return {ok:true,seq:seq,item:null};
            var item=queue.shift().item;lastBanner=now;return deliver(item,false);
        },
        item:function(id){
            var found=null;sources.forEach(function(s){prune(s);state[s.id].items.forEach(function(i){if(i.id===id)found=i;});});
            delivered.forEach(function(i){if(i.id===id&&stamp(i)>=clock()-RETENTION)found=i;});return found;
        }
    };
}
module.exports={createStore:createStore,RETENTION:RETENTION,MAX_ITEMS:MAX_ITEMS};
