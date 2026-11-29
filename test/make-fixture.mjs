import fs from "node:fs";
const rec = [[1,16,6,1012.06,"459235581591810048"],[2,14,8,1079.28,"458815461451100160"],[3,11,11,931.64,"327984304330113024"],[4,14,8,1046.60,"856565374114709504"],[5,9,13,837.10,"856565979235340288"],[6,11,11,959.52,"856567964634320896"],[7,21,1,1236.82,"633093631334510592"],[8,5,17,708.76,"459082430779748352"],[9,1,21,653.04,"858729610559488000"],[10,17,5,1108.46,"858810197345419264"],[11,6,16,762.08,"858814036593176576"],[12,15,7,1073.94,"858823832369213440"],[13,10,12,844.24,"593170972845072384"],[14,4,18,701.18,"846840872501882880"]];
const names = {"327984304330113024":["MochaDelight","Narcos Industries"],"458815461451100160":["NickAdam308","Olave Garden"],"459082430779748352":["tcinelli29","Hungry Dogs"],"459235581591810048":["Raders7","Bad Newz Kennels"],"593170972845072384":["mattgraeff27","Team Points For"],"633093631334510592":["mabed77","Breece's Pieces"],"846840872501882880":["jcrute","Starvin' Marvin"],"856565374114709504":["qalehn1997","Team That Never Sleeps"],"856565979235340288":["nburns16",null],"856567964634320896":["Fruc",null],"858729610559488000":["kylebrumbaugh24","Nashville Bag Fumblers"],"858810197345419264":["bean98","Team Bean"],"858814036593176576":["Pellll","Dirty Mikes and the Boys"],"858823832369213440":["jackbaum",null]};
const rosters = rec.map(([rid,w,l,pf,o])=>({roster_id:rid,owner_id:o,settings:{wins:w,losses:l,ties:0,fpts:Math.floor(pf),fpts_decimal:Math.round((pf%1)*100)}}));
const users = Object.entries(names).map(([id,[dn,tn]])=>({user_id:id,display_name:dn,avatar:null,metadata:tn?{team_name:tn}:{}}));
let s=7; const r=()=>(s=(s*16807)%2147483647)/2147483647;
const m = {};
const w13 = {1:1,2:6,3:3,4:6,5:7,6:4,7:5,8:4,9:2,10:2,11:7,12:1,13:5,14:3};
for (let w=1; w<=14; w++){
  const perm=[...Array(14).keys()].map(i=>i+1).sort(()=>r()-0.5);
  const mids={}; perm.forEach((rid,k)=>mids[rid]=Math.floor(k/2)+1);
  const use = w===13? w13 : mids;
  m[w]=rec.map(([rid,,,pf])=>({roster_id:rid,matchup_id:use[rid],points: w<=11? +(pf/11 + (r()-0.5)*40).toFixed(2) : 0}));
}
const league={name:"Gentleman’s Dynasty League",season:"2026",status:"in_season",total_rosters:14,settings:{playoff_teams:6,playoff_week_start:15,leg:12,last_scored_leg:11,divisions:0,league_average_match:1,start_week:1}};
fs.writeFileSync("fixture.json", JSON.stringify({league,rosters,users,matchupsByWeek:m}));
