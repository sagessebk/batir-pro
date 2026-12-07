"use strict";
const $ = id => document.getElementById(id);
const roles = [...$("role").options].map(o => o.value);
const pages = ["Fil d’actualité", "Suivi CRM", "Collectifs", "Marketplace", "Assistant"];
const categories = ["Opportunité", "Réalisation", "Discussion"];
const priorities = [["Opportunité","Discussion","Réalisation"],["Réalisation","Discussion","Opportunité"],["Opportunité","Réalisation","Discussion"]];
const catalog = [
  ["Formation","Établir le métré d’un petit bâtiment","Cours vidéo · Quantification"],
  ["Outil numérique","Modèle de devis par lot","Tableur · Estimation"],
  ["Prestation","Visite technique avant rénovation","Sur rendez-vous · Diagnostic"],
  ["Matériel","Niveau laser de chantier","Retrait sur place · Outillage"]
];
const initial = [
  {id:"ecole",type:"Opportunité",title:"Rénover les sanitaires d’une école",author:"Institution / ONG",body:"Nous recherchons une équipe de plomberie et de maçonnerie. Les offres individuelles et collectives sont acceptées.",pay:"Via la plateforme"},
  {id:"atelier",type:"Réalisation",title:"Une toiture ventilée pour un atelier",author:"Professionnel",body:"Notre équipe présente la rénovation de la charpente et la pose d’une couverture ventilée."},
  {id:"devis",type:"Discussion",title:"Que prévoir dans un devis de rénovation ?",author:"Maître d’ouvrage",body:"Quelles informations fournissez-vous aux artisans avant une première visite ?"}
];
const key = "batir-pro.prototype.v1";
let db;
try { db = JSON.parse(localStorage.getItem(key)); } catch {}
db ??= {posts:initial,profiles:{},products:[],role:roles[0]};
let role = roles.includes(db.role) ? db.role : roles[0];
let page = pages[0], filter = "Tout";
const save = () => {try {localStorage.setItem(key,JSON.stringify(db));} catch {$("status").textContent="Stockage indisponible. Les changements restent visibles pendant cette session.";}};
const profile = () => db.profiles[role] ??= {leads:[],teams:[],mode:"À la demande",rules:[]};
const esc = s => String(s ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const option = s => '<option>'+esc(s)+'</option>';
const uid = () => Math.random().toString(36).slice(2)+Date.now().toString(36);
function button(parent,label,act,pressed){
  const b=document.createElement("button"); b.textContent=label; b.onclick=act;
  if(pressed!==undefined)b.setAttribute("aria-pressed",pressed);
  parent.append(b); return b;
}
function openForm(title,fields,onSave,submit="Enregistrer"){
  $("heading").textContent=title;
  $("fields").replaceChildren();
  for(const [name,label,type,choices] of fields){
    const wrap=document.createElement("label");wrap.textContent=label;wrap.style.marginBottom=".65rem";
    const input=document.createElement(type==="select"?"select":type==="textarea"?"textarea":"input");
    if(type==="select")input.innerHTML=choices.map(option).join("");
    else if(type!=="textarea")input.type=type;
    input.name=name;input.required=true;wrap.append(input);$("fields").append(wrap);
  }
  $("form").querySelector(".primary").textContent=submit;
  $("form").onsubmit=e=>{e.preventDefault();const values=Object.fromEntries([...new FormData(e.target)].map(([k,v])=>[k,v.trim()]));if(Object.values(values).some(v=>!v))return;onSave(values);save();$("dialog").close();render();};
  $("dialog").showModal();
}
$("cancel").onclick=()=>$("dialog").close();
function card(type,title,body,meta,actions=[]){
  const a=document.createElement("article");a.className="card";
  a.innerHTML='<span class="tag">'+esc(type)+'</span><h3>'+esc(title)+'</h3><p>'+esc(body)+'</p><small>'+esc(meta)+'</small>';
  if(actions.length){const box=document.createElement("div");box.className="actions";for(const [label,act] of actions)button(box,label,act);a.append(box);}
  $("content").append(a);
}
function tabs(items){
  const t=document.createElement("div");t.className="tabs";$("content").append(t);
  for(const x of items)button(t,x,()=>{filter=x;render();},x===filter);
}
function go(x){page=x;filter="Tout";$("status").textContent="";render();}
function lead(title,contact,stage){
  const l={id:uid(),title,contact,stage,notes:[]};profile().leads.unshift(l);return l;
}
function publish(){
  openForm("Publier dans le réseau",[["type","Publication","select",categories],["title","Titre","text"],["body","Description","textarea"]],v=>{db.posts.unshift({...v,id:uid(),author:role});filter="Tout";},"Publier");
}
function applyTo(p){
  openForm("Préparer une candidature",[["team","Candidature","select",["En individuel",...profile().teams.map(t=>t.name)]],["body","Proposition pour le client","textarea"]],v=>{
    const l=lead(p.title,p.author,"Offre déposée");l.notes.push(v.team+" · "+v.body);l.post=p.id;
    (p.offers??=[]).push({team:v.team,body:v.body,from:role});$("status").textContent="Candidature enregistrée dans la démonstration et ajoutée à votre suivi.";
  },"Déposer l’offre");
}
function feed(){
  tabs(["Tout",...categories]);const order=priorities[roles.indexOf(role)];
  const posts=db.posts.filter(p=>filter==="Tout"||p.type===filter).sort((a,b)=>order.indexOf(a.type)-order.indexOf(b.type));
  posts.forEach(p=>{const actions=[];
    if(p.type==="Opportunité"&&role!==p.author)actions.push(["Soumettre une offre",()=>applyTo(p)]);
    if(p.offers?.length&&p.author===role)actions.push(["Voir les offres",()=>{openForm("Offres reçues",[],()=>{},"Fermer");$("fields").textContent=p.offers.map(o=>o.team+" · "+o.from+" — "+o.body).join("\n");}]);
    actions.push(["Discussion ("+(p.comments?.length||0)+")",()=>{openForm(p.title,[["message","Votre message","textarea"]],v=>(p.comments??=[]).push({from:role,text:v.message}),"Ajouter au fil");const history=document.createElement("div");for(const c of p.comments||[]){const line=document.createElement("p");line.textContent=c.from+" · "+c.text;history.append(line);} $("fields").prepend(history);}]);
    card(p.type,p.title,p.body,p.author+(p.pay?" · "+p.pay:""),actions);});
}
function createLead(){
  openForm("Ajouter un dossier au CRM",[["title","Projet ou besoin","text"],["contact","Interlocuteur","text"]],v=>lead(v.title,v.contact,role===roles[0]?"Prospect":"À consulter"));
}
function crm(){
  const stages=role===roles[0]?["Prospect","Devis en préparation","Offre déposée","À relancer","Terminé"]:["À consulter","Candidature reçue","En discussion","Retenu","Terminé"];
  if(!profile().leads.length)card("Suivi privé","Votre premier dossier","Ajoutez un projet et son interlocuteur pour suivre vos échanges.","Visible dans cette vue du profil.");
  for(const l of profile().leads)card(l.stage,l.title,l.contact,l.notes.at(-1)||"Aucune note",[
    ["Mettre à jour",()=>openForm("Mettre à jour le dossier",[["stage","Étape","select",[l.stage,...stages.filter(s=>s!==l.stage)]],["note","Note de suivi","textarea"]],v=>{l.stage=v.stage;l.notes.push(v.note);})],
    ["Historique",()=>{openForm("Historique du dossier",[],()=>{},"Fermer");$("fields").textContent=l.notes.join(" • ")||"Aucune note.";}]
  ]);
}
function team(old){
  openForm(old?"Réunir à nouveau cette équipe":"Créer un collectif",[["name","Nom du collectif","text"],["project","Chantier concerné","text"],["members","Collègues à inviter et rôles proposés","textarea"]],v=>profile().teams.unshift({...v,id:uid()}));
  if(old){$("form").elements.namedItem("name").value=old.name;$("form").elements.namedItem("members").value=old.members;}
}
function market(){
  tabs(["Tout",...catalog.map(c=>c[0])]);
  for(const [cat,title,body] of [...db.products,...catalog].filter(c=>filter==="Tout"||filter===c[0]))card(cat,title,body,"Catalogue de démonstration",[["Suivre dans mon CRM",()=>{lead(title,"Marketplace Bâtir Pro","À consulter");save();go(pages[1]);}]]);
}
function assistant(){
  card("Préférences","Niveau d’initiative",profile().mode,"Réglage propre à ce profil.",[["Régler l’assistant",()=>openForm("Initiative de l’assistant",[["mode","Mode","select",[...new Set([profile().mode,"À la demande","Suggestions privées","Relances autorisées"])]]],v=>profile().mode=v.mode)]]);
  if(profile().mode!=="À la demande"){
    const follow=profile().leads.filter(l=>l.stage==="À relancer");
    card("Suggestion privée","Dossiers à relancer",follow.map(l=>l.title).join(" · ")||"Aucun dossier marqué « À relancer ».","D’après votre CRM.");
  }
  if(profile().mode==="Relances autorisées"){
    card("Automatisation","Règles de relance","Choisissez le destinataire, le déclencheur et le texte de chaque règle.","Simulation locale",[["Créer une règle",()=>openForm("Autoriser une relance",[["to","Destinataire","text"],["when","Déclencheur","text"],["msg","Message autorisé","textarea"]],v=>profile().rules.push(v))]]);
    profile().rules.forEach(r=>card("Règle enregistrée",r.to,r.msg,r.when));
  }
  card("Guide","Comment déposer une offre ?","Ouvrez une opportunité dans le fil, choisissez une candidature individuelle ou un collectif, puis décrivez votre proposition.","Guide de démonstration");
}
const views=[
  ["Le réseau du BTP","Découvrez les chantiers, les réalisations et les échanges qui correspondent à votre profil.","Publier",publish,feed],
  ["Mon suivi CRM","Gardez vos projets, vos échanges et vos prochaines actions au même endroit.","Ajouter un dossier",createLead,crm],
  ["Mes collectifs","Réunissez des compétences autour d’un chantier et retrouvez votre équipe pour le suivant.","Créer un collectif",()=>team(),()=>{if(!profile().teams.length)card("Équipe de projet","Votre premier collectif","Créez un collectif, indiquez les rôles et préparez une candidature commune.","Les invitations sont simulées.");profile().teams.forEach(t=>card("Équipe de projet",t.name,t.project,t.members,[["Réunir à nouveau cette équipe",()=>team(t)]]));}],
  ["Marketplace","Formations, outils, prestations et matériel pour vos chantiers.","Ajouter une annonce",()=>openForm("Nouvelle annonce",[["cat","Catégorie","select",catalog.map(c=>c[0])],["title","Titre","text"],["body","Description et conditions","textarea"]],v=>{db.products.unshift([v.cat,v.title,v.body]);filter="Tout";}),market],
  ["Mon assistant","Consultez votre activité et préparez vos règles de suivi.","Consulter mon activité",()=>{$("status").textContent=profile().leads.length+" dossier(s) dans votre CRM et "+profile().teams.length+" collectif(s) dans votre espace.";},assistant]
];
function render(){
  const [title,intro,action,handler,draw]=views[pages.indexOf(page)];
  $("role").value=role;$("nav").replaceChildren();pages.forEach(x=>button($("nav"),x,()=>go(x),page===x));
  $("title").textContent=title;$("intro").textContent=intro;$("new").textContent=action;$("new").onclick=handler;
  $("content").replaceChildren();draw();
  $("side").innerHTML='<span class="tag">Mon espace</span><h2>'+esc(role)+'</h2><p>'+profile().leads.length+' dossier(s) suivi(s)</p><p>'+profile().teams.length+' collectif(s) de projet</p>';
  button($("side"),page===pages[1]?"Ouvrir mon assistant":"Ouvrir mon CRM",()=>go(page===pages[1]?pages[4]:pages[1]));
}
$("role").onchange=()=>{role=$("role").value;db.role=role;save();go(page);};
render();
