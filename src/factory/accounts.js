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
  assignment_pending:"تم إنشاء بيانات الدخول دون ربطها. أعد المحاولة بنفس المورد والبريد وكلمة المرور الأولى.",
  weak_password:"اختر كلمة مرور أقوى، لا تقل عن 12 حرفاً.",
  invalid_input:"راجع بيانات الموظف والبريد وكلمة المرور (12 إلى 128 حرفاً).",
  email_address_invalid:"عنوان البريد غير صالح.",
  lookup_failed:"تعذر التحقق من حساب المصنع. أعد المحاولة بعد استعادة الاتصال.",
  create_failed:"تعذر تسجيل بيانات الدخول لدى خدمة الحسابات. أعد المحاولة لاحقاً.",
  23505:"اسم المورد مسجل بالفعل. اختره من القائمة.",
  42501:"هذه العملية متاحة لمسؤول التوريد الرئيسي فقط.",
  401:"انتهت صلاحية الجلسة. سجّل دخولك من جديد.",
  403:"هذه العملية متاحة لمسؤول التوريد الرئيسي فقط.",
  429:"محاولات كثيرة. انتظر قليلاً قبل المحاولة من جديد."
};

export function accountMessage(reason) {
  return messages[reason?.code] || "تعذر الاتصال بخدمة الحسابات. حدّث القائمة قبل إعادة المحاولة.";
}

export async function createFactoryMember(client, details) {
  const body = {...details,action:"create-member",name:details.name.trim(),email:details.email.trim().toLowerCase()};
  const {data,error} = await client.functions.invoke("glass-factory-admin",{body});
  if (data?.ok && !error) return data;
  const response = error?.context;
  const failure = response?.json ? await response.json().catch(() => null) : data;
  const code = failure?.code || response?.status;
  throw Object.assign(new Error("Factory provisioning failed"),{code});
}
