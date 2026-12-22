import React, {useState} from "react";
import {KeyRound} from "lucide-react";
import {accountMessage} from "./accounts.js";

export function PasswordForm({member,submit,cancel}) {
  const [busy,setBusy]=useState(false);
  const [dirty,setDirty]=useState(false);
  const [message,setMessage]=useState("");
  async function save(event) {
    event.preventDefault();
    if (busy) return;
    const form=event.currentTarget;
    const values=new FormData(form);
    const password=values.get("password");
    if (password!==values.get("repeat")) return setMessage("تأكيد كلمة المرور غير مطابق.");
    if (member && !window.confirm("تغيير كلمة المرور لحساب "+member.email+"؟")) return;
    setBusy(true);
    try {
      await submit(values.get("current"),password);
      form.reset();
      setDirty(false);
      setMessage("تم تغيير كلمة المرور.");
    } catch (error) { setMessage(accountMessage(error)); }
    finally { setBusy(false); }
  }
  return <form className="factory-password" onSubmit={save} data-unsaved={dirty||busy} onChange={()=>{setDirty(true);setMessage("");}}>
    {member && <strong>تعيين كلمة مرور · <bdi>{member.email}</bdi></strong>}
    <fieldset disabled={busy} className="factory-form">
      {!member && <label>كلمة المرور الحالية<input dir="ltr" name="current" type="password" autoComplete="current-password" required/></label>}
      <label>كلمة المرور الجديدة<input dir="ltr" name="password" type="password" placeholder="12 حرفاً على الأقل" minLength={12} maxLength={128} autoComplete="new-password" required/></label>
      <label>تأكيد كلمة المرور<input dir="ltr" name="repeat" type="password" minLength={12} maxLength={128} autoComplete="new-password" required/></label>
      <button type="submit" className="primary"><KeyRound size={16}/>{busy?"جار الحفظ…":"تغيير كلمة المرور"}</button>
      {cancel && <button type="button" onClick={cancel}>إلغاء</button>}
    </fieldset>
    {message && <p role="status" className="scan-message">{message}</p>}
  </form>;
}
