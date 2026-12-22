export function supplyAlias(value) {
  const [local,domain] = value.trim().toLowerCase().split("@");
  if (!local || !domain || local.includes("+") || local.length > 54 || value.length > 244) return "";
  return local + "+ydsupply@" + domain;
}

const messages = {
  email_in_use:"البريد مسجل بالفعل. استخدم عنوان دخول منفصلاً للمصنع. لن تتغير كلمة مرور الحساب الحالي.",
  already_active:"الحساب مفعّل بالفعل. يمكنك تغيير الصلاحية من قائمة الموظفين.",
  another_supplier:"هذا البريد مرتبط بمورد آخر. أدخل عنوان دخول مختلفاً.",
  disabled:"الحساب موقوف. اختر «تفعيل» بجوار اسم الموظف.",
  missing_supplier:"المورد غير موجود. حدّث قائمة الموردين واختر المورد من جديد.",
  assignment_pending:"بيانات الدخول موجودة لكن ربطها بالمصنع لم يكتمل. يمكن لمسؤول التسجيل الأصلي إكمال الربط بنفس البريد والمصنع دون تغيير كلمة المرور.",
  assignment_conflict:"بيانات الحساب لا تطابق تسجيل المصنع. راجع المصنع والصلاحية مع مسؤول التوريد. لا تحذف الحساب.",
  assignment_unconfirmed:"تعذر تأكيد حالة الحساب. حدّث قائمة الموظفين قبل المحاولة مرة أخرى. لا تحذف الحساب.",
  weak_password:"اختر كلمة مرور أقوى، لا تقل عن 12 حرفاً.",
  invalid_input:"راجع بيانات الموظف والبريد وكلمة المرور (12 إلى 128 حرفاً).",
  email_address_invalid:"عنوان البريد غير صالح.",
  lookup_failed:"تعذر التحقق من حساب المصنع. أعد المحاولة بعد استعادة الاتصال.",
  create_failed:"تعذر إتمام تسجيل الموظف. راجع حساب المصنع وصلاحية المسؤول ثم حدّث قائمة الموظفين.",
  23505:"اسم المورد مسجل بالفعل. اختره من القائمة.",
  42501:"ليست لديك صلاحية لتنفيذ هذه العملية لهذا المصنع.",
  401:"انتهت صلاحية الجلسة. سجّل دخولك من جديد.",
  403:"ليست لديك صلاحية إدارة هذا الحساب.",
  access_denied:"لا يمكنك تعديل بيانات هذا الحساب. راجع صلاحيتك والمصنع المختار.",
  same_password:"اختر كلمة مرور مختلفة عن الحالية.",
  invalid_credentials:"كلمة المرور الحالية غير صحيحة.",
  current_password_invalid:"كلمة المرور الحالية غير صحيحة.",
  invalid_current_password:"كلمة المرور الحالية غير صحيحة.",
  reauthentication_needed:"سجّل الدخول من جديد لتأكيد هويتك قبل تغيير كلمة المرور.",
  reset_failed:"تعذر تغيير كلمة المرور. حاول مرة أخرى.",
  over_request_rate_limit:"محاولات كثيرة. انتظر قليلاً قبل المحاولة من جديد.",
  429:"محاولات كثيرة. انتظر قليلاً قبل المحاولة من جديد."
};

export function accountMessage(reason) {
  return messages[reason?.code] || "تعذر الاتصال بخدمة الحسابات. حدّث القائمة قبل إعادة المحاولة.";
}

export function createFactoryMember(client, details) {
  return teamAction(client,{...details,action:"create-member",name:details.name.trim(),email:details.email.trim().toLowerCase()});
}

export function resetFactoryPassword(client,member,password) {
  return teamAction(client,{action:"reset-password",supplierId:member.supplier_id,memberId:member.id,password});
}

export async function changeOwnPassword(client,current,password) {
  const {data,error}=await client.auth.updateUser({current_password:current,password});
  if (error) throw error;
  if (!data?.user) throw Object.assign(new Error("Password change failed"),{code:"reset_failed"});
}

async function teamAction(client,body) {
  const {data,error} = await client.functions.invoke("glass-factory-admin",{body});
  if (data?.ok && !error) return data;
  const response = error?.context;
  const failure = response?.json ? await response.json().catch(() => null) : data;
  const code = failure?.code || response?.status;
  throw Object.assign(new Error("Factory provisioning failed"),{code});
}
