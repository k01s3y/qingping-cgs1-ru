'use strict';
// Five slots at local 00:00–06:00, twenty-five slots at 06:00–24:00.
// A fixed UTC offset is supplied by the installer, independent of device time.
function withOffset(OFFSET) {
    if (typeof OFFSET !== 'number' || !isFinite(OFFSET) || OFFSET % 60 !== 0 ||
            OFFSET < -720 * 60 || OFFSET > 840 * 60) throw new Error('offset');
    var DAY=86400,NIGHT_END=21600,NIGHT_STEP=4320,DAY_STEP=2592;
    function localDayStart(t){return Math.floor((t+OFFSET)/DAY)*DAY-OFFSET;}
    function slotsForDay(midnight){
        var out=[],i;for(i=0;i<5;i++)out.push(midnight+i*NIGHT_STEP);
        for(i=0;i<25;i++)out.push(midnight+NIGHT_END+i*DAY_STEP);
        return out;
    }
    function slotAtOrBefore(t){
        var slots=slotsForDay(localDayStart(t)),answer=slots[0];
        slots.forEach(function(s){if(s<=t)answer=s;});return answer;
    }
    function slotAfter(t){
        var start=localDayStart(t),slots=slotsForDay(start);
        for(var i=0;i<slots.length;i++)if(slots[i]>t)return slots[i];
        return start+DAY;
    }
    function nextAttempt(meta,now){
        // A resumed process may use the current slot once. Past slots are never
        // replayed; the actual attempt time is reserved before contacting Yandex.
        var newest=meta.last_attempt||0;
        meta.attempts.forEach(function(t){newest=Math.max(newest,t);});
        var due=Math.max(now,newest?slotAfter(newest):now);
        var attempts=meta.attempts.slice().sort(function(a,b){return a-b;});
        // Exact cutoff frees an attempt: windows are (due-window, due]. This keeps
        // a full 30-slot schedule from drifting forward by a second every day.
        for(var pass=0;pass<3;pass++){
            var previous=due;
            var day=attempts.filter(function(t){return t>due-DAY;});
            var month=attempts.filter(function(t){return t>due-31*DAY;});
            if(day.length>=30)due=Math.max(due,day[day.length-30]+DAY);
            if(month.length>=1000)due=Math.max(due,month[month.length-1000]+31*DAY);
            if(due===previous)break;
        }
        return due;
    }
    return {nextAttempt:nextAttempt,slotsForDay:slotsForDay,localDayStart:localDayStart,
        slotAtOrBefore:slotAtOrBefore,slotAfter:slotAfter,night_interval_seconds:NIGHT_STEP,
        day_interval_seconds:DAY_STEP,utc_offset_seconds:OFFSET,daily_limit:30,monthly_limit:1000};
}
module.exports = withOffset(0);
module.exports.withOffset = withOffset;
