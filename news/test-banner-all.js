'use strict';
// Local archive fixtures only. No listener, publisher requests, or device access.
var assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path');
var api=require('./news-service'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'cgs1-banner-all-'));
var now=1794675000,clock=function(){return now;},store=api.createStore(dir,clock);
var general=api.SOURCES[0],security=api.SOURCES[3],passed=0;
function item(id,channel){return {id:id,title:'Fixture '+id,channel:channel,published_at:now,
    source:'Local fixture',body:'Full text '+id,summary:'Summary',text_kind:'full'};}
function ingest(source,id){store.complete(source,[item(id,source.channel)],null);}
function check(name,fn){fn();passed++;console.log('PASS: '+name);}
try {
    check('all accepts both source topics without replaying initial contents',function(){
        assert.strictEqual(store.setSettings({banner_channel:'all'}),true);
        ingest(general,'general-seed');ingest(security,'security-seed');
        assert.strictEqual(store.settings().banner_channel,'all');
        assert.strictEqual(store.bannerStatus().queued,0);assert.strictEqual(store.banner().item,null);
    });
    check('all delivers general and security with original article topic and shared cooldown',function(){
        now++;ingest(general,'general-new');ingest(security,'security-new');
        assert.strictEqual(store.bannerStatus().queued,2);
        var g=store.banner();assert.strictEqual(g.item.id,'general-new');assert.strictEqual(g.item.channel,'general');
        assert.strictEqual(g.test,false);assert.strictEqual(g.duration_ms,3000);
        assert.strictEqual(store.item(g.item.id).body,'Full text general-new');
        assert.strictEqual(store.banner().item,null);now+=59;assert.strictEqual(store.banner().item,null);
        now++;var s=store.banner();assert.strictEqual(s.item.id,'security-new');assert.strictEqual(s.item.channel,'security');
        assert.strictEqual(store.item(s.item.id).channel,'security');assert.strictEqual(store.bannerStatus().queued,0);
    });
    check('all preserves per-update and total queue bounds',function(){
        store.setSettings({banner_channel:'all'});
        function batch(source,prefix){var rows=[];for(var i=0;i<20;i++)rows.push(item(prefix+i,source.channel));store.complete(source,rows,null);}
        batch(general,'bound-g-');assert.strictEqual(store.bannerStatus().queued,3);
        batch(security,'bound-s-');assert.strictEqual(store.bannerStatus().queued,6);
        batch(general,'bound-g2-');assert.strictEqual(store.bannerStatus().queued,9);
        batch(security,'bound-s2-');assert.strictEqual(store.bannerStatus().queued,10);
    });
    check('selective topics clear old mixed queue and exclude the other source',function(){
        ['general','security'].forEach(function(mode){
            assert.strictEqual(store.setSettings({banner_channel:mode}),true);
            assert.strictEqual(store.bannerStatus().queued,0);now+=60;
            ingest(general,'selected-'+mode+'-g');ingest(security,'selected-'+mode+'-s');
            assert.strictEqual(store.bannerStatus().queued,1);
            var result=store.banner();assert.strictEqual(result.item.channel,mode);
            assert.strictEqual(result.item.id,'selected-'+mode+(mode==='general'?'-g':'-s'));
            assert.strictEqual(store.bannerStatus().queued,0);
        });
    });
    check('off suppresses both topics and explicit internal test API remains available',function(){
        assert.strictEqual(store.setSettings({banner_channel:'off'}),true);now+=60;
        ingest(general,'off-g');ingest(security,'off-s');
        assert.strictEqual(store.bannerStatus().queued,0);assert.strictEqual(store.banner().item,null);
        assert.strictEqual(store.testBanner('security').ok,true);
        var manual=store.banner();assert.strictEqual(manual.test,true);assert.strictEqual(manual.item.channel,'security');
        assert.strictEqual(store.settings().banner_channel,'off');
    });
    check('all persists through restart, retaining per-source startup suppression',function(){
        store.setSettings({banner_channel:'all'});store.flush(true);
        assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir,'settings.json'),'utf8')).banner_channel,'all');
        store=api.createStore(dir,clock);assert.strictEqual(store.settings().banner_channel,'all');
        ingest(general,'restart-g-seed');ingest(security,'restart-s-seed');
        assert.strictEqual(store.bannerStatus().queued,0);
        ingest(general,'restart-g-next');ingest(security,'restart-s-next');
        assert.strictEqual(store.bannerStatus().queued,2);
        assert.strictEqual(store.banner().item.channel,'general');now+=60;
        assert.strictEqual(store.banner().item.channel,'security');
        assert.strictEqual(store.setSettings({banner_channel:'invalid'}),false);
        assert.strictEqual(store.settings().banner_channel,'all');
    });
    console.log('PASS: '+passed+' all-topic banner suites; no external access');
} finally {
    fs.readdirSync(dir).forEach(function(name){fs.unlinkSync(path.join(dir,name));});fs.rmdirSync(dir);
}
