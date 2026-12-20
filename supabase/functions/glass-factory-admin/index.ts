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
  if (body.action !== "create-member") return reply(400,{ error:"Unknown action" });
  const { error:access } = await caller.rpc("glass_supply_master_profile");
  if (access) return reply(403,{ error:"Factory master access required" });
  const email = text(body.email,255).toLowerCase();
  const name = text(body.name,160);
  const supplier = text(body.supplierId,120);
  const role = text(body.role,20);
  const password = typeof body.password === "string" ? body.password : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length>254 || !name || !supplier || !["manager","production","dispatch"].includes(role) || password.length < 12 || password.length > 128)
    return reply(400,{ code:"invalid_input" });
  const {data:login,error:lookupError} = await service.rpc("glass_supply_login_state",{
    in_actor:user.id,in_email:email,in_supplier:supplier
  });
  if (lookupError || !login) return reply(503,{code:"lookup_failed"});
  if (!["new","pending"].includes(login.state)) return reply(409,{code:login.state});
  let accountId = login.id;
  if (login.state === "new") {
    const { data,error } = await service.auth.admin.createUser({
      email,password,email_confirm:true,
      app_metadata:{ glass_factory_only:true,supply_master:user.id,supply_supplier:supplier },
      user_metadata:{ display_name:name }
    });
    if (error || !data.user) {
      const code = error?.code || "";
      if (["email_exists","user_already_exists"].includes(code)) return reply(409,{code:"email_in_use"});
      if (code === "weak_password" || code === "email_address_invalid") return reply(400,{code});
      return reply(503,{code:"create_failed"});
    }
    accountId = data.user.id;
  }
  // A retry must never reset credentials or move an already assigned identity.
  const result = await service.rpc("glass_provision_factory_member",{ in_actor:user.id,in_auth_id:accountId,in_supplier:supplier,in_name:name,in_role:role });
  if (result.error) return reply(409,{code:result.error.code === "23505" ? "already_active" : "assignment_pending"});
  return reply(201,{ ok:true,id:accountId,resumed:login.state === "pending" });
});
