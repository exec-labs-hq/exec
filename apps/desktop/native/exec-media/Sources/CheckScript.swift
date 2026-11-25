import Foundation

struct CheckResult: JSONRepresentable {
    let findings: [[String: Any]]
    func jsonObject() -> [String: Any] { ["findings": findings] }
}

enum CheckScript {
    static let maxFindings = 50

    static let documentStartSource =
        "(function(){window.__execLoadErrors=[];" +
        "window.addEventListener('error',function(e){var t=e&&e.target;" +
        "if(t&&t!==window&&t.tagName&&window.__execLoadErrors.length<64){" +
        "var g=String(t.tagName).toLowerCase();" +
        "if(g==='img'||g==='script'||g==='link'||g==='source'){" +
        "var s=t.id?('#'+t.id):g,u=t.getAttribute('src')||t.getAttribute('href')||g;" +
        "window.__execLoadErrors.push({selector:s,u:u,message:'Failed to load '+g+' asset ('+u+').'});" +
        "}}},true);})();"

    static let auditSource = """
    const findings=[],tRound=Math.round(timeSec*1000)/1000;
    function add(level,code,sel,message){
    if(findings.length<50){const o={level,code,time:tRound,message};if(sel)o.selector=sel;findings.push(o);}
    }
    function selOf(el){
    if(!el||!el.tagName)return undefined;
    if(el.id)return '#'+el.id;
    const c=typeof el.className==='string'?el.className.trim().split(/\\s+/)[0]:'';
    return el.tagName.toLowerCase()+(c?'.'+c:'');
    }
    function effOp(el,stopAt){
    let cur=el,op=1;
    while(cur&&cur.nodeType===1){
    const cs=window.getComputedStyle(cur);
    if(cs.display==='none'||cs.visibility==='hidden')return 0;
    const v=parseFloat(cs.opacity);if(Number.isFinite(v))op*=v;
    if(op<=0.02||cur===stopAt)break;cur=cur.parentElement;
    }
    return op;
    }
    function directTxt(el){
    for(let n=el.firstChild;n;n=n.nextSibling){if(n.nodeType===3&&n.nodeValue&&n.nodeValue.trim())return true;}
    return false;
    }
    function wordHost(el){
    const ch=el.children;if(!ch||!ch.length)return false;
    for(let i=0;i<ch.length;i++){
    if(ch[i].tagName!=='SPAN')return false;
    const d=window.getComputedStyle(ch[i]).display;
    if(d!=='inline'&&d!=='inline-block')return false;
    }
    return Boolean((el.textContent||'').trim());
    }
    function painted(cs){
    const bg=cs.backgroundColor||'';
    const okBg=bg&&bg!=='transparent'&&!/^rgba\\(\\s*\\d+\\s*,\\s*\\d+\\s*,\\s*\\d+\\s*,\\s*0(?:\\.0+)?\\s*\\)$/i.test(bg);
    const bw=parseFloat(cs.borderTopWidth)||parseFloat(cs.borderLeftWidth)||0;
    return Boolean(okBg||(cs.backgroundImage&&cs.backgroundImage!=='none')||bw>0||(cs.boxShadow&&cs.boxShadow!=='none'));
    }
    const root=document.getElementById('root')||document.body;
    if(includeOnce){
    const seen=new Set();
    function normP(u){return String(u||'').replace(/^execmedia:\\/\\/[^/]+\\//i,'').replace(/^[./]+/,'').split(/[?#]/)[0];}
    for(const it of (window.__execLoadErrors||[])){
    const k=normP(it.u)||((it.selector||'')+':'+it.message);
    if(!seen.has(k)){seen.add(k);add('error','load_error',it.selector,it.message);}
    }
    for(const p of (failedSchemePaths||[])){
    const k=normP(p);
    if(k&&!seen.has(k)){seen.add(k);add('error','load_error',undefined,'Asset failed to load ('+p+').');}
    }
    for(const img of Array.from(root.querySelectorAll('img'))){
    const src=img.getAttribute('src'),k=normP(src);
    if(src&&k&&img.complete&&img.naturalWidth===0&&!seen.has(k)){
    seen.add(k);add('error','load_error',selOf(img),'Image asset failed to decode ('+src+').');
    }
    }
    }
    const GEN=new Set(['sans-serif','serif','monospace','system-ui','-apple-system','blinkmacsystemfont','ui-sans-serif','ui-serif','ui-monospace','cursive','fantasy']);
    function fontMissing(primary){
    const c=primary.replace(/^["']+|["']+$/g,'').trim();
    if(!c||GEN.has(c.toLowerCase()))return false;
    if(document.fonts){
    let m=false,ok=false;
    document.fonts.forEach(f=>{if(f.family.replace(/^["']+|["']+$/g,'').trim().toLowerCase()===c.toLowerCase()){m=true;if(f.status==='loaded')ok=true;}});
    if(m)return !ok;
    }
    const ctx=document.createElement('canvas').getContext('2d');if(!ctx)return false;
    const p='mmmmmmmmmmlliWW0123',q='"'+c.replace(/"/g,'')+'"';
    ctx.font='72px monospace';const mw=ctx.measureText(p).width;
    ctx.font='72px serif';const sw=ctx.measureText(p).width;
    ctx.font='72px '+q+', monospace';const tm=ctx.measureText(p).width;
    ctx.font='72px '+q+', serif';const ts=ctx.measureText(p).width;
    return Math.abs(tm-mw)<0.05&&Math.abs(ts-sw)<0.05;
    }
    const boxes=[],seenF=new Set();let vis=0;
    for(const el of Array.from(root.querySelectorAll('*'))){
    if(el.classList&&el.classList.contains('motion-host'))continue;
    const tag=el.tagName.toLowerCase();
    if(tag==='style'||tag==='script'||tag==='defs'||effOp(el,root)<=0.02)continue;
    const cs=window.getComputedStyle(el),r=el.getBoundingClientRect(),area=r.width*r.height;
    if(area<2)continue;
    const pw=el.parentElement&&el.parentElement!==root&&wordHost(el.parentElement);
    const isTxt=!pw&&(directTxt(el)||wordHost(el));
    const isMed=(tag==='img'&&el.naturalWidth>0)||tag==='svg'||tag==='canvas';
    if(!isTxt&&!isMed&&!painted(cs))continue;
    const inter=Math.max(0,Math.min(canvasW,r.right)-Math.max(0,r.left))*Math.max(0,Math.min(canvasH,r.bottom)-Math.max(0,r.top));
    if(inter>4)vis++;
    if(inter/area<0.5){add('error','off_canvas',selOf(el),'Visible element lies mostly outside the canvas frame.');continue;}
    if(!isTxt)continue;
    if(includeOnce){
    const ff=(cs.fontFamily||'').split(',')[0]||'',fk=ff.trim().toLowerCase();
    if(fk&&!seenF.has(fk)&&fontMissing(ff)){seenF.add(fk);add('warn','font_fallback',selOf(el),'Requested font '+ff.trim()+' resolved to a fallback font.');}
    }
    const hOv=el.clientWidth>0&&el.scrollWidth>el.clientWidth+2&&cs.overflowX!=='visible';
    const vOv=el.clientHeight>0&&el.scrollHeight>el.clientHeight+2&&cs.overflowY!=='visible';
    const edge=r.left<-2||r.top<-2||r.right>canvasW+2||r.bottom>canvasH+2;
    let clip=false,anc=el.parentElement;
    while(anc&&anc!==root){
    if(!anc.classList.contains('motion-host')&&window.getComputedStyle(anc).display!=='inline'){
    const ar=anc.getBoundingClientRect();
    if(ar.width>0&&ar.height>0&&(r.right>ar.right+3||r.left<ar.left-3)){clip=true;break;}
    }
    anc=anc.parentElement;
    }
    if(hOv||vOv||edge||clip)add('error','text_overflow',selOf(el),'Text box exceeds its container or canvas bounds.');
    const p916=Math.abs((canvasW/canvasH)-(9/16))<0.05;
    const minX=canvasW*0.08,maxX=canvasW*0.92,minY=canvasH*0.08,maxY=p916?canvasH*0.82:canvasH*0.92;
    if(r.left<minX-0.5||r.right>maxX+0.5||r.top<minY-0.5||r.bottom>maxY+0.5)add('warn','unsafe_zone',selOf(el),'Text enters the outer safe-margin boundary.');
    boxes.push({el,r,area});
    }
    for(let i=0;i<boxes.length;i++){
    for(let j=i+1;j<boxes.length;j++){
    const a=boxes[i],b=boxes[j];
    if(a.el.contains(b.el)||b.el.contains(a.el))continue;
    const ox=Math.max(0,Math.min(a.r.right,b.r.right)-Math.max(a.r.left,b.r.left));
    const oy=Math.max(0,Math.min(a.r.bottom,b.r.bottom)-Math.max(a.r.top,b.r.top));
    if((ox*oy)/Math.min(a.area,b.area)>0.20)add('error','overlap_text',selOf(b.el),'Text box overlaps another text element by more than 20 percent.');
    }
    }
    if(vis===0)add('warn','empty_frame',undefined,'No visible motion content rendered at this timestamp.');
    return JSON.stringify(findings);
    """

    static func decodeFindings(_ jsonString: String, remainingCap: Int) throws -> [[String: Any]] {
        guard remainingCap > 0,
              let data = jsonString.data(using: .utf8),
              let arr = try JSONSerialization.jsonObject(with: data) as? [[String: Any]]
        else { return [] }
        return arr.count <= remainingCap ? arr : Array(arr.prefix(remainingCap))
    }
}
