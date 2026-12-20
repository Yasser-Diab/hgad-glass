// Convert once at the document boundary. Running balances never add fractional currency.
export function cents(value) {
  const n=Number(value);
  const result=Math.round((n+Number.EPSILON)*100);
  if(!Number.isSafeInteger(result) || n<0) throw new Error("GLASS_INVALID_AMOUNT");
  return result;
}
export function statement(data,from="",to="") {
  const lines=[];
  const unpriced=[];
  for(const item of data.orders) {
    if(item.state==="withdrawn") continue;
    if(item.amount==null || !item.date) {unpriced.push(item);continue;}
    lines.push({...item,kind:"invoice",debit:cents(item.amount),credit:0});
  }
  for(const item of data.payments) if(!item.voided)
    lines.push({...item,kind:"payment",credit:cents(item.amount),debit:0});
  lines.sort((a,b)=>a.date.localeCompare(b.date)||a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id));
  let opening=0,debit=0,credit=0;
  const entries=[];
  for(const line of lines) {
    if(from && line.date<from) opening+=line.debit-line.credit;
    else if(!to || line.date<=to) {
      debit+=line.debit;
      credit+=line.credit;
      entries.push({...line,balance:opening+debit-credit});
    }
  }
  return {opening,debit,credit,closing:opening+debit-credit,entries,unpriced};
}

export function billingError(error) {
  if(error?.code==="PGRST202" || error?.code==="42883")return "خدمة حسابات المصنع غير مفعّلة على الخادم. احتفظ بالإدخال لحين تحديث الخدمة.";
  if(error?.code==="23505")return "الاسم مسجل بالفعل. اختر العميل من القائمة.";
  if(error?.code==="42501")return "هذه العملية متاحة لمسؤول المصنع فقط.";
  return ({
    GLASS_INVALID_AMOUNT:"راجع المبلغ وأدخل قيمة صحيحة بمنزلتين عشريتين كحد أقصى.",
    GLASS_RESERVED_CUSTOMER:"حساب HGAD مخصص للطلبات الواردة ولا يمكن تغيير اسمه.",
    GLASS_INVALID_PRICE:"أدخل سعر المتر لكل بند أو إجمالي الفاتورة بمنزلتين عشريتين كحد أقصى.",
    GLASS_RECORD_CHANGED:"تغيّر السجل. حدّث الحساب وراجع البيانات قبل إعادة المحاولة.",
    GLASS_JOB_LOCKED:"بدأ تنفيذ الطلب. يمكن تعديل السعر فقط دون تغيير مواصفات القطع.",
    GLASS_BATCH_CONFLICT:"سبق تسجيل هذا الطلب ببيانات مختلفة. راجع طلبات المصنع قبل المتابعة.",
    GLASS_INVALID_JOB:"راجع المقاسات والكميات والمواصفات. الحد الأقصى 200 بند و5000 قطعة.",
    GLASS_CUSTOMER_REQUIRED:"اختر عميلاً مسجلاً للمصنع أو أضف العميل أولاً.",
    GLASS_INVALID_CUSTOMER:"راجع اسم العميل وبيانات الاتصال.",
    GLASS_CUSTOMER_LOCKED:"لا يمكن نقل فاتورة محفوظة إلى عميل آخر."
  })[error?.message] || "تعذر تأكيد العملية. تحقق من الاتصال وراجع الحساب قبل المحاولة مجدداً.";
}
