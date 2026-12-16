export function localTime(iso:string,zone:string) {
  const parts=new Intl.DateTimeFormat("sv-SE",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date(iso));
  const val=(k:string)=>parts.find(p=>p.type===k)!.value;
  return val("year")+"-"+val("month")+"-"+val("day")+"T"+val("hour")+":"+val("minute");
}
// Round-trip candidates on both sides of DST. Don't silently pick one fold.
export function eventISO(wall:string,zone:string){
  const approx=Date.parse(wall+"Z");
  if(!Number.isFinite(approx))return "";
  const matches=new Set<string>();
  for(const delta of [-86400000,0,86400000]){
    const t=approx+delta;
    const offset=Date.parse(localTime(new Date(t).toISOString(),zone)+"Z")-t;
    const iso=new Date(approx-offset).toISOString();
    if(localTime(iso,zone)===wall)matches.add(iso);
  }
  return matches.size===1?[...matches][0]:"";
}
export function calendarLink(s:{id:string;title:string;start:string;duration:number;venue:string;status:string;revision:number},url:string) {
  const clean=(t:string)=>t.replace(/[\\;,]/g,m=>"\\"+m).replace(/[\r\n]+/g,"\\n");
  const utc=(t:number)=>new Date(t).toISOString().replace(/[-:]|\.\d{3}/g,"");
  const start=Date.parse(s.start);
  return "data:text/calendar;charset=utf-8,"+encodeURIComponent(["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//Find and Study//Events//EN","BEGIN:VEVENT",
    "UID:"+s.id+"@findandstudy.com","DTSTAMP:"+utc(Date.now()),"DTSTART:"+utc(start),"DTEND:"+utc(start+s.duration*60000),
    "SUMMARY:"+clean(s.title),"LOCATION:"+clean(s.venue||""),"URL:"+url,"SEQUENCE:"+s.revision,
    "STATUS:"+(s.status==="cancelled"?"CANCELLED":"CONFIRMED"),"END:VEVENT","END:VCALENDAR",""].join("\r\n"));
}
