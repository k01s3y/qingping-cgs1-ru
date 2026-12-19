'use strict';
// Offline tests. Network and DNS are substituted with deterministic fixtures.
var assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
var child = require('child_process'), EventEmitter = require('events').EventEmitter;
var https = require('https'), dns = require('dns');
var config = require('./feed-config'), service = require('./news-service');
var base = fs.mkdtempSync(path.join(os.tmpdir(), 'cgs1-feeds-'));
var file = path.join(base, 'feeds.json'), passed = 0;
var rss = {name:'Новое',url:'https://news.example/fixture/private.xml?value=sample'};
var atom = {name:'Tech',url:'https://tech.example/news.atom',channel:'security'};
var data = {defaults:[], feeds:[rss,atom]};
var now = Date.parse('2026-11-14T20:00:00Z') / 1000;
function clock(){ return now; }
function test(name, fn){ fn(); passed++; console.log('PASS '+name); }
function ids(sources){ return sources.map(function(s){return s.id;}); }
function cli(){
    return child.spawnSync(process.execPath,[path.join(__dirname,'feed-config.js'),file],{encoding:'utf8'});
}
function fixture(name){ return fs.readFileSync(path.join(__dirname,'fixtures',name),'utf8'); }
function fetch(source, xml){
    var result;
    service.fetchSource(source, 'fixture', now, function(error, items){
        assert.strictEqual(error,null);
        result=items;
    }, function(address, ca, limit, callback, redirects, conditional, host){
        assert.strictEqual(address,source.url);
        assert.strictEqual(host,source.url.split('/')[2]);
        callback(null,xml);
    });
    return result;
}
try {
    test('built-in order, defaults, add, replace and disable',function(){
        var defaults=['tass','rbc','interfax','nvd','cisa-kev'];
        assert.deepStrictEqual(ids(config.load(file,true)),defaults);
        assert.deepStrictEqual(ids(config.load(path.join(__dirname,'feeds.example.json'))),defaults);
        assert.deepStrictEqual(ids(config.configure({})),defaults);
        assert.deepStrictEqual(config.configure({defaults:[]}),[]);
        assert.deepStrictEqual(ids(config.configure({defaults:['nvd','cisa-kev']})),defaults.slice(3));
        assert.strictEqual(config.configure({feeds:[rss]}).length,6);
        assert.strictEqual(config.configure(data).length,2);
        assert.strictEqual(config.configure(data)[0].interval,60);
        assert.strictEqual(config.configure(data)[1].interval,1800);
        assert.strictEqual(config.configure(data)[0].id,config.configure({feeds:[atom,rss]})[6].id);
        assert.strictEqual(service.selectDue({},now,[]),undefined);
        config.defaults.forEach(function(s){if(s.url)assert(config.parseAddress(s.url));});
        assert(config.parseAddress(service.nvdUrl(now-10,now,0,100)));
    });
    test('reject malformed settings, duplicates and unsafe addresses',function(){
        var many=[];
        for(var i=0;i<9;i++)many.push({name:'Test',url:'https://feed.example/'+i});
        [null, [], {default:[]}, {defaults:null}, {defaults:['tass','tass']},{defaults:['other']},
            {feeds:[rss,rss]}, {feeds:many},{feeds:{}},{feeds:[{name:'T',url:config.defaults[0].url}]},
            {feeds:[{name:'<tag>',url:rss.url}]}, {feeds:[{name:' ',url:rss.url}]},
            {feeds:[{name:'T',url:rss.url,id:'file'}]}, {feeds:[{name:'T',url:rss.url,channel:'other'}]}
        ].forEach(function(value){assert.throws(function(){config.configure(value);},/invalid_feed_config/);});
        ['http://news.example/rss','https://user:pass@news.example','https://news.example:443/a',
            'https://news.example/a#fragment','https://host.local/a','https://localhost/a',
            'https://server.home.arpa/a','https://[::1]/a','https://127.0.0.1/a','https://10.1/a',
            'https://news.example\\other.test/a','https://news.example/a\nb','https://news.example/код',
            'https://news.example/a%','https://news..example/','file:///file','https://news.example/'+new Array(2049).join('x')
        ].forEach(function(value){assert.throws(function(){config.parseAddress(value);},/invalid_feed_config/);});
    });
    test('installer validates JSON offline and never echoes private content',function(){
        assert.strictEqual(cli().status,1);
        fs.writeFileSync(file,'\uFEFF'+JSON.stringify(data));
        assert.strictEqual(cli().status,0);
        fs.writeFileSync(file,'{"feeds":['+JSON.stringify(rss)+',PRIVATE_FIXTURE]}');
        var result=cli();
        assert.strictEqual(result.status,1);
        assert(!/PRIVATE_FIXTURE|news\.example|private\.xml/.test(result.stdout+result.stderr));
        assert.throws(function(){config.load(file,true);},/invalid_feed_config/);
        fs.writeFileSync(file,'{}'+new Array(32769).join(' '));
        assert.throws(function(){config.load(file);},/invalid_feed_config/);
    });
    test('custom RSS and Atom persist by channel without exposing URLs or HTTP validators',function(){
        fs.writeFileSync(file,JSON.stringify(data));
        var sources=config.load(file), general=sources[0], security=sources[1];
        var store=service.createStore(base,clock);
        assert.strictEqual(store.settings().banner_channel,'all');
        assert.deepStrictEqual(Object.keys(store.state),ids(sources));
        assert.strictEqual(service.selectDue(store.state,now,sources).id,general.id);
        store.reserve(general);
        assert.strictEqual(service.selectDue(store.state,now,sources).id,security.id);
        store.complete(general,fetch(general,fixture('rss-general.xml')),null,{validators:{etag:'fixture-only'}});
        store.complete(security,fetch(security,fixture('atom-news.xml')),null);
        assert.strictEqual(store.banner().item,null);
        var result=store.news('general'), tech=store.news('security');
        assert.strictEqual(result.items[0].source,rss.name);
        assert.strictEqual(tech.items[0].source,atom.name);
        assert.strictEqual(tech.items[0].kind,'news');
        assert(!/private\.xml|fixture-only/.test(JSON.stringify(result)));
        assert.strictEqual(store.item(result.items[0].id).url,'');
        store.complete(security,fetch(security,fixture('atom-news.xml').replace('atom-xhtml','new-article')),null);
        assert.strictEqual(store.banner().item.channel,'security');
        store.setSettings({banner_channel:'off'});
        store.flush(true);
        fs.writeFileSync(file,JSON.stringify({defaults:[],feeds:[{name:'Updated',url:rss.url}]}));
        var next=service.createStore(base,clock);
        assert.strictEqual(next.settings().banner_channel,'off');
        assert.strictEqual(next.news('general').items[0].source,'Updated');
        assert.strictEqual(next.news('security').items.length,0);
    });
    test('DNS checks reject local and special-use addresses before connecting',function(){
        ['127.0.0.1','10.1.1.1','169.254.0.1','100.64.1.1','172.31.0.2','192.168.1.1','198.18.1.1',
            '192.0.2.1','203.0.113.1','239.1.1.1','::1'].forEach(function(ip){assert(!config.publicIPv4(ip));});
        var lookup=dns.lookup;
        try {
            var answers=[{address:'192.168.0.1',family:4}], count=0;
            dns.lookup=function(host,options,cb){cb(null,answers);};
            config.lookupPublic('news.example',{},function(e){count++;assert(e);});
            answers.push({address:'8.8.8.8',family:4});
            config.lookupPublic('news.example',{},function(e,ip){count++;assert.ifError(e);assert.strictEqual(ip,'8.8.8.8');});
            assert.strictEqual(count,2);
        } finally { dns.lookup=lookup; }
    });
    test('HTTPS redirects stay on one host and use TLS verification and checked DNS on each request',function(){
        var original=https.request, calls=[], error, source=config.configure(data)[0];
        try {
            https.request=function(opts, receive){
                calls.push(opts);
                var req=new EventEmitter();
                req.abort=function(){};
                req.end=function(){
                    var res=new EventEmitter();
                    res.headers={location:calls.length===1 ? '/redirect' : 'https://tass.ru/rss/v2.xml'};
                    res.statusCode=302;
                    receive(res);
                };
                return req;
            };
            service.fetchSource(source,'fixture',now,function(e){error=e;});
        } finally { https.request=original; }
        assert.strictEqual(error,'url');
        assert.strictEqual(calls.length,2);
        assert.strictEqual(calls[1].path,'/redirect');
        calls.forEach(function(opts){
            assert.strictEqual(opts.rejectUnauthorized,true);
            assert.strictEqual(opts.lookup,config.lookupPublic);
            assert.strictEqual(opts.hostname,'news.example');
            assert.strictEqual(opts.family,4);
        });
    });
    console.log('PASS '+passed+' feed configuration suites, offline.');
} finally {
    fs.readdirSync(base).forEach(function(name){fs.unlinkSync(path.join(base,name));});
    fs.rmdirSync(base);
}
