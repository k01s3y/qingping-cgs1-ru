'use strict';
// Official CVE 5 records, mirrored by CIRCL Vulnerability-Lookup.
// Reuse CVSS/date/identity validation, while preserving the true source label.
var security=require('./security-parser');
function parse(input,now){
    if(!Array.isArray(input)||input.length>1000)throw new Error('schema');
    var rows=[];
    input.forEach(function(record){
        var meta=record && record.cveMetadata,cna=record && record.containers && record.containers.cna;
        if(!meta||meta.state!=='PUBLISHED'||!cna)return;
        var metrics={},versions={cvssV4_0:'cvssMetricV40',cvssV3_1:'cvssMetricV31',cvssV3_0:'cvssMetricV30',cvssV2_0:'cvssMetricV2'};
        function add(container,type){
            if(!container||!Array.isArray(container.metrics))return;
            container.metrics.slice(0,100).forEach(function(m){
                Object.keys(versions).forEach(function(k){
                    if(!m[k])return;var key=versions[k];
                    if(!metrics[key])metrics[key]=[];
                    metrics[key].push({type:type,source:container.providerMetadata && container.providerMetadata.shortName||'CNA',cvssData:m[k]});
                });
            });
        }
        add(cna,'Primary');
        if(Array.isArray(record.containers.adp))record.containers.adp.slice(0,10).forEach(function(c){add(c,'Secondary');});
        rows.push({cve:{id:meta.cveId,published:meta.datePublished,lastModified:meta.dateUpdated,
            vulnStatus:'Published',descriptions:cna.descriptions,metrics:metrics}});
    });
    return security.parseNvd({vulnerabilities:rows},now).filter(function(i){
        return i.published_at && i.published_at<=now+300 && i.published_at>=now-7*86400;
    }).slice(0,30).map(function(i){
        // Same CVE identity across providers avoids duplicate alerts during failover.
        i.source_id='cve-circl';i.source='CVE · CIRCL';i.url='https://www.cve.org/CVERecord?id='+i.cves[0];
        i.body=i.body.replace('Published in NVD:','CVE published:').replace('NVD status:','CVE status:');return i;
    });
}
module.exports={parse:parse};
