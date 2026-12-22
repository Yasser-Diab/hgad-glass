import { createClient } from "npm:@supabase/supabase-js@2.110.0";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store"
};
const reply = (status: number, value: Record<string, unknown>) => new Response(JSON.stringify(value),{ status,headers });
const text = (value: unknown, limit: number) => typeof value === "string" ? value.trim().slice(0,limit) : "";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null,{ status:204,headers });
  if (request.method !== "POST") return reply(405,{ error:"Method not allowed" });
  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  const secret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !secret) return reply(503,{ error:"Factory administration is not configured" });
  const token = request.headers.get("Authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1];
  if (!token) return reply(401,{ error:"Authentication required" });
  const auth = { persistSession:false,autoRefreshToken:false,detectSessionInUrl:false };
  const caller = createClient(url,anon,{ auth,global:{ headers:{ Authorization:`Bearer ${token}` } } });
  const { data:{ user },error:authError } = await caller.auth.getUser(token);
  if (authError || !user) return reply(401,{ error:"Authentication required" });
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return reply(400,{ error:"Invalid request" });
  const service = createClient(url,secret,{ auth });
  if (!["create-member","reset-password"].includes(body.action)) return reply(400,{ error:"Unknown action" });
  const email = text(body.email,255).toLowerCase();
  const name = text(body.name,160);
  const supplier = text(body.supplierId,120);
  const role = text(body.role,20);
  const password = typeof body.password === "string" ? body.password : "";
  if (!supplier || password.length < 12 || password.length > 128) return reply(400,{code:"invalid_input"});
  if (body.action === "reset-password") {
    const target = text(body.memberId,64);
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(target)) return reply(400,{code:"invalid_input"});
    const {data:allowed,error:access} = await service.rpc("glass_supply_reset_allowed",{
      in_actor:user.id,in_supplier:supplier,in_target:target
    });
    if (access || allowed !== true) return reply(403,{code:"access_denied"});
    const {data,error} = await service.auth.admin.updateUserById(target,{password});
    if (error || !data.user) {
      if (["weak_password","same_password"].includes(error?.code || "")) return reply(400,{code:error?.code});
      return reply(503,{code:"reset_failed"});
    }
    return reply(200,{ok:true});
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length>254 || !name || !["manager","production","dispatch"].includes(role))
    return reply(400,{ code:"invalid_input" });
  const lookup = () => service.rpc("glass_supply_login_state",{
    in_actor:user.id,in_email:email,in_supplier:supplier
  });
  const {data:login,error:lookupError} = await lookup();
  if (lookupError?.code === "42501") return reply(403,{code:"access_denied"});
  if (lookupError || !login) return reply(503,{code:"lookup_failed"});
  if (!["new","pending"].includes(login.state)) return reply(409,{code:login.state});
  if (login.state==="pending" && !login.id) return reply(503,{code:"lookup_failed"});
  let accountId = login.id;
  if (login.state === "new") {
    const { data,error } = await service.auth.admin.createUser({
      email,password,email_confirm:true,
      // The database binds this identity inside Auth's transaction, even if
      // Auth fills in app_metadata after the initial INSERT.
      app_metadata:{ glass_factory_only:true,supply_master:user.id,supply_supplier:supplier,
        supply_initial_role:role,supply_initial_name:name },
      user_metadata:{ display_name:name }
    });
    if (error || !data.user) {
      const code = error?.code || "";
      if (["email_exists","user_already_exists"].includes(code)) {
        const {data:current} = await lookup();
        return reply(409,{code:["already_active","disabled"].includes(current?.state) ? current.state : "email_in_use"});
      }
      if (code === "weak_password" || code === "email_address_invalid") return reply(400,{code});
      if (error?.status===429) return reply(429,{code:"over_request_rate_limit"});
      return reply(503,{code:"create_failed"});
    }
    accountId = data.user.id;
  }
  // Idempotent confirmation also finishes interrupted registrations made by previous versions.
  const result = await service.rpc("glass_provision_factory_member",{ in_actor:user.id,in_auth_id:accountId,in_supplier:supplier,in_name:name,in_role:role });
  if (result.error) {
    if (result.error.code==="42501") return reply(403,{code:"access_denied"});
    if (result.error.code==="22023") return reply(409,{code:"assignment_conflict"});
    const {data:current,error:checkError} = await lookup();
    if (!checkError && ["already_active","disabled","email_in_use","another_supplier","missing_supplier"].includes(current?.state))
      return reply(409,{code:current.state});
    if (!checkError && current?.state==="pending" && current.id===accountId)
      return reply(409,{code:"assignment_pending"});
    return reply(503,{code:"assignment_unconfirmed"});
  }
  return reply(201,{ ok:true,id:accountId,resumed:login.state === "pending" });
});
