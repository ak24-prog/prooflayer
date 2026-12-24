const corsHeaders = (origin, env) => ({
  "Access-Control-Allow-Origin": origin === env.FRONTEND_ORIGIN ? origin : "null",
  "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type,Authorization",
  "Vary": "Origin"
});
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers }
});
const clean = (v, max = 5000) => typeof v === "string" ? v.trim().slice(0, max) : "";
const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const allowed = (v, list, fallback) => list.includes(v) ? v : fallback;
const enc = new TextEncoder();
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
const unb64url = value => Uint8Array.from(atob(value.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-value.length%4)%4)), c=>c.charCodeAt(0));
async function hmac(secret, value) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(value)));
}
async function makeToken(email, secret) {
  const head = b64url(enc.encode(JSON.stringify({alg:"HS256",typ:"JWT"})));
  const body = b64url(enc.encode(JSON.stringify({sub:email,role:"owner",iss:"prooflayer",aud:"prooflayer-private",exp:Math.floor(Date.now()/1000)+28800})));
  const input = head+"."+body;
  return input+"."+b64url(await hmac(secret,input));
}
async function verifyToken(token, secret, email) {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const expected = b64url(await hmac(secret,parts[0]+"."+parts[1]));
  if (expected !== parts[2]) return false;
  try {
    const payload = JSON.parse(new TextDecoder().decode(unb64url(parts[1])));
    return payload.sub === email && payload.role === "owner" && payload.iss === "prooflayer" &&
      payload.aud === "prooflayer-private" && payload.exp > Math.floor(Date.now()/1000);
  } catch { return false; }
}
async function verifyPassword(password, stored) {
  const [salt, hash] = (stored || "").split(":");
  if (!salt || !hash) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({name:"PBKDF2",salt:unb64url(salt),iterations:310000,hash:"SHA-256"},key,256);
  return b64url(bits) === hash;
}
const fail = (status, message, headers) => json({error:message},status,headers);
async function readBody(request) {
  try { return await request.json(); } catch { return null; }
}
async function route(request, env) {
  const url = new URL(request.url), path = url.pathname, method = request.method;
  if (method === "GET" && path === "/api/health") return json({ok:true,service:"ProofLayer API",storage:"Cloudflare D1"});
  if (method === "POST" && path === "/api/auth/login") {
    const body = await readBody(request);
    if (!body) return fail(400,"Invalid JSON.");
    const email = clean(body.email,254).toLowerCase(), password = typeof body.password === "string" ? body.password : "";
    if (email !== env.ADMIN_EMAIL.toLowerCase() || !(await verifyPassword(password,env.ADMIN_PASSWORD_HASH))) return fail(401,"Email or password is incorrect.");
    return json({token:await makeToken(email,env.JWT_SECRET),expiresIn:28800,user:{email,role:"owner"}});
  }
  const auth = request.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!(await verifyToken(token,env.JWT_SECRET,env.ADMIN_EMAIL.toLowerCase()))) return fail(401,"Sign in to access your private workspace.");
  if (method === "GET" && path === "/api/auth/me") return json({user:{email:env.ADMIN_EMAIL,role:"owner"}});

  if (path === "/api/projects" && method === "GET") {
    const {results} = await env.DB.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all(); return json(results);
  }
  if (path === "/api/projects" && method === "POST") {
    const b=await readBody(request), name=clean(b?.name,120); if(!name)return fail(400,"Project name is required.");
    const id=uuid(),t=now();
    await env.DB.prepare("INSERT INTO projects(id,name,description,platform,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
      .bind(id,name,clean(b.description,2000),allowed(b.platform,["Web","Mobile","Game","API","Web3"],"Web"),"active",t,t).run();
    return json(await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(id).first(),201);
  }
  let m=path.match(/^\/api\/projects\/([^/]+)$/);
  if(m && method==="PATCH"){
    const old=await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(m[1]).first();if(!old)return fail(404,"Project not found.");
    const b=await readBody(request),name=b.name===undefined?old.name:clean(b.name,120);if(!name)return fail(400,"Project name is required.");
    await env.DB.prepare("UPDATE projects SET name=?,description=?,platform=?,status=?,updated_at=? WHERE id=?")
      .bind(name,b.description===undefined?old.description:clean(b.description,2000),allowed(b.platform,["Web","Mobile","Game","API","Web3"],old.platform),allowed(b.status,["active","archived"],old.status),now(),m[1]).run();
    return json(await env.DB.prepare("SELECT * FROM projects WHERE id=?").bind(m[1]).first());
  }
  if(m && method==="DELETE"){const r=await env.DB.prepare("DELETE FROM projects WHERE id=?").bind(m[1]).run();return r.meta.changes?new Response(null,{status:204}):fail(404,"Project not found.");}

  m=path.match(/^\/api\/projects\/([^/]+)\/(test-cases|bugs|runs)$/);
  if(m){
    const projectId=m[1],kind=m[2],table=kind==="test-cases"?"test_cases":kind==="bugs"?"bugs":"test_runs";
    if(!(await env.DB.prepare("SELECT id FROM projects WHERE id=?").bind(projectId).first()))return fail(404,"Project not found.");
    if(method==="GET"){const orderColumn=kind==="runs"?"executed_at":"created_at";const {results}=await env.DB.prepare("SELECT * FROM "+table+" WHERE project_id=? ORDER BY "+orderColumn+" DESC").bind(projectId).all();return json(results);}
    if(method==="POST"){
      const b=await readBody(request);if(!b)return fail(400,"Invalid JSON.");const id=uuid(),t=now();
      if(kind==="test-cases"){
        const title=clean(b.title,180);if(!title)return fail(400,"Test case title is required.");
        await env.DB.prepare("INSERT INTO test_cases(id,project_id,title,steps,expected_result,priority,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").bind(id,projectId,title,clean(b.steps),clean(b.expectedResult),allowed(b.priority,["low","medium","high","critical"],"medium"),"not_run",t,t).run();
      }else if(kind==="bugs"){
        const title=clean(b.title,180);if(!title)return fail(400,"Bug title is required.");
        await env.DB.prepare("INSERT INTO bugs(id,project_id,title,description,severity,status,steps_to_reproduce,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").bind(id,projectId,title,clean(b.description),allowed(b.severity,["low","medium","high","critical"],"medium"),"open",clean(b.stepsToReproduce),t,t).run();
      }else{
        const name=clean(b.name,180);if(!name)return fail(400,"Test run name is required.");
        await env.DB.prepare("INSERT INTO test_runs(id,project_id,name,environment,result,notes,executed_at) VALUES(?,?,?,?,?,?,?)").bind(id,projectId,name,clean(b.environment,120),allowed(b.result,["in_progress","passed","failed","blocked"],"in_progress"),clean(b.notes),t).run();
        return json(await env.DB.prepare("SELECT * FROM test_runs WHERE id=?").bind(id).first(),201);
      }
      return json(await env.DB.prepare("SELECT * FROM "+table+" WHERE id=?").bind(id).first(),201);
    }
  }
  m=path.match(/^\/api\/(test-cases|bugs)\/([^/]+)$/);
  if(m){
    const kind=m[1],id=m[2],table=kind==="test-cases"?"test_cases":"bugs",old=await env.DB.prepare("SELECT * FROM "+table+" WHERE id=?").bind(id).first();
    if(method==="PATCH"){
      if(!old)return fail(404,"Record not found.");const b=await readBody(request);
      if(kind==="test-cases")await env.DB.prepare("UPDATE test_cases SET title=?,steps=?,expected_result=?,priority=?,status=?,updated_at=? WHERE id=?").bind(b.title===undefined?old.title:clean(b.title,180),b.steps===undefined?old.steps:clean(b.steps),b.expectedResult===undefined?old.expected_result:clean(b.expectedResult),allowed(b.priority,["low","medium","high","critical"],old.priority),allowed(b.status,["not_run","passed","failed","blocked"],old.status),now(),id).run();
      else await env.DB.prepare("UPDATE bugs SET title=?,description=?,severity=?,status=?,steps_to_reproduce=?,updated_at=? WHERE id=?").bind(b.title===undefined?old.title:clean(b.title,180),b.description===undefined?old.description:clean(b.description),allowed(b.severity,["low","medium","high","critical"],old.severity),allowed(b.status,["open","in_progress","resolved","closed"],old.status),b.stepsToReproduce===undefined?old.steps_to_reproduce:clean(b.stepsToReproduce),now(),id).run();
      return json(await env.DB.prepare("SELECT * FROM "+table+" WHERE id=?").bind(id).first());
    }
    if(method==="DELETE"){const r=await env.DB.prepare("DELETE FROM "+table+" WHERE id=?").bind(id).run();return r.meta.changes?new Response(null,{status:204}):fail(404,"Record not found.");}
  }
  return fail(404,"Route not found.");
}
export default {
  async fetch(request,env) {
    const origin=request.headers.get("Origin")||"";
    const headers=corsHeaders(origin,env);
    if(request.method==="OPTIONS")return new Response(null,{status:204,headers});
    if(origin!==env.FRONTEND_ORIGIN)return fail(403,"Origin not allowed.");
    try{return await route(request,env).then(response=>{const h=new Headers(response.headers);for(const [k,v] of Object.entries(headers))h.set(k,v);return new Response(response.body,{status:response.status,headers:h});});}
    catch(error){console.error("ProofLayer API error",error);return fail(500,"Unexpected server error.",headers);}
  }
};
