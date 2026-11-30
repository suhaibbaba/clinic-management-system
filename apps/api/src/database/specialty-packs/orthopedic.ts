import { LOOKUP_LIST } from "@clinic/shared";
import type { SpecialtyPack } from "@api/database/specialty-packs/specialty-pack";

const drug = (
  name: string,
  turkish: string,
  regimen: { perDose?: number; timesPerDay?: number; days: number },
  note?: string,
) => ({
  code: name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 48),
  name: { ar: name, en: name, tr: turkish },
  meta: { ...regimen, ...(note && { note }) },
});

export const ORTHOPEDIC_PACK: SpecialtyPack = {
  procedures: [
    {
      code: "ORTHO-CONSULT",
      name: { ar: "استشارة عظام", en: "Orthopedic consultation", tr: "Ortopedi muayenesi" },
    },
    {
      code: "ORTHO-FOLLOW",
      name: { ar: "زيارة متابعة", en: "Follow-up visit", tr: "Kontrol muayenesi" },
    },
    {
      code: "ORTHO-EMERG",
      name: {
        ar: "زيارة عظام طارئة",
        en: "Emergency orthopedic visit",
        tr: "Acil ortopedi muayenesi",
      },
    },
    {
      code: "CAST-UL",
      name: {
        ar: "تجبير الطرف العلوي",
        en: "Cast application, upper limb",
        tr: "Alçı uygulaması, üst ekstremite",
      },
    },
    {
      code: "CAST-LL",
      name: {
        ar: "تجبير الطرف السفلي",
        en: "Cast application, lower limb",
        tr: "Alçı uygulaması, alt ekstremite",
      },
    },
    { code: "CAST-OFF", name: { ar: "فك الجبس", en: "Cast removal", tr: "Alçı çıkarma" } },
    { code: "CAST-CHANGE", name: { ar: "تغيير الجبس", en: "Cast change", tr: "Alçı değişimi" } },
    {
      code: "BACKSLAB",
      name: {
        ar: "تركيب جبيرة خلفية (نصف جبس)",
        en: "Back slab application",
        tr: "Arka atel (yarım alçı) uygulaması",
      },
    },
    {
      code: "SPICA",
      name: { ar: "تركيب جبس سبايكا", en: "Spica cast application", tr: "Spika alçı uygulaması" },
    },
    {
      code: "PONSETI",
      name: {
        ar: "تجبير متسلسل للقدم الحنفاء (بونسيتي)",
        en: "Clubfoot serial casting (Ponseti)",
        tr: "Pes ekinovarus seri alçılama (Ponseti)",
      },
    },
    {
      code: "SPLINT",
      name: { ar: "تركيب جبيرة", en: "Splint application", tr: "Atel uygulaması" },
    },
    { code: "BRACE-FIT", name: { ar: "تركيب دعامة", en: "Brace fitting", tr: "Ortez uygulaması" } },
    {
      code: "STRAPPING",
      name: {
        ar: "تضميد وتثبيت بالشريط اللاصق",
        en: "Strapping and taping",
        tr: "Bandajlama ve bantlama",
      },
    },
    {
      code: "CLOSED-RED",
      name: { ar: "رد مغلق للكسر", en: "Closed reduction", tr: "Kapalı redüksiyon" },
    },
    {
      code: "DISLOC-RED",
      name: {
        ar: "رد خلع المفصل",
        en: "Joint dislocation reduction",
        tr: "Eklem çıkığı redüksiyonu",
      },
    },
    {
      code: "JOINT-ASP",
      name: { ar: "شفط سائل المفصل", en: "Joint aspiration", tr: "Eklem aspirasyonu" },
    },
    {
      code: "INJ-STEROID",
      name: {
        ar: "حقن كورتيزون داخل المفصل",
        en: "Intra-articular steroid injection",
        tr: "Eklem içi steroid enjeksiyonu",
      },
    },
    {
      code: "INJ-HA",
      name: {
        ar: "حقن حمض الهيالورونيك",
        en: "Hyaluronic acid injection",
        tr: "Hyaluronik asit enjeksiyonu",
      },
    },
    {
      code: "INJ-PRP",
      name: {
        ar: "حقن البلازما الغنية بالصفائح (PRP)",
        en: "PRP injection",
        tr: "PRP enjeksiyonu",
      },
    },
    {
      code: "INJ-TRIGGER",
      name: { ar: "حقن نقاط الألم", en: "Trigger point injection", tr: "Tetik nokta enjeksiyonu" },
    },
    {
      code: "INJ-TENDON",
      name: { ar: "حقن غمد الوتر", en: "Tendon sheath injection", tr: "Tendon kılıfı enjeksiyonu" },
    },
    {
      code: "INJ-NERVE",
      name: { ar: "حقن إحصار عصبي", en: "Nerve block injection", tr: "Sinir bloğu enjeksiyonu" },
    },
    {
      code: "INJ-EPIDURAL",
      name: {
        ar: "حقن كورتيزون فوق الجافية",
        en: "Epidural steroid injection",
        tr: "Epidural steroid enjeksiyonu",
      },
    },
    {
      code: "DRESSING",
      name: { ar: "غيار على الجرح", en: "Wound dressing", tr: "Yara pansumanı" },
    },
    { code: "SUTURE", name: { ar: "خياطة جرح", en: "Wound suturing", tr: "Yara dikişi" } },
    {
      code: "DEBRIDE",
      name: {
        ar: "تنظيف الجرح وإزالة الأنسجة الميتة",
        en: "Wound debridement",
        tr: "Yara debridmanı",
      },
    },
    {
      code: "I-AND-D",
      name: { ar: "شق وتصريف", en: "Incision and drainage", tr: "İnsizyon ve drenaj" },
    },
    {
      code: "PIN-CARE",
      name: { ar: "العناية بمكان المسامير", en: "Pin site care", tr: "Pin yeri bakımı" },
    },
    { code: "SUTURE-OFF", name: { ar: "فك الغرز", en: "Suture removal", tr: "Dikiş alma" } },
    {
      code: "KWIRE-OFF",
      name: { ar: "إزالة أسلاك كيرشنر", en: "K-wire removal", tr: "K-teli çıkarma" },
    },
    {
      code: "ORIF",
      name: {
        ar: "رد مفتوح وتثبيت داخلي (ORIF)",
        en: "Open reduction and internal fixation (ORIF)",
        tr: "Açık redüksiyon ve iç tespit (ORIF)",
      },
    },
    {
      code: "KWIRE-FIX",
      name: {
        ar: "تثبيت بأسلاك كيرشنر عبر الجلد",
        en: "Percutaneous K-wire fixation",
        tr: "Perkütan K-teli ile tespit",
      },
    },
    {
      code: "IM-NAIL",
      name: {
        ar: "تثبيت بمسمار نخاعي",
        en: "Intramedullary nailing",
        tr: "İntramedüller çivileme",
      },
    },
    {
      code: "DHS",
      name: {
        ar: "تثبيت ببرغي الورك الديناميكي",
        en: "Dynamic hip screw fixation",
        tr: "Dinamik kalça vidası ile tespit",
      },
    },
    {
      code: "EX-FIX",
      name: {
        ar: "تركيب مثبت خارجي",
        en: "External fixator application",
        tr: "Eksternal fiksatör uygulaması",
      },
    },
    {
      code: "ARTHRO-KNEE",
      name: { ar: "تنظير الركبة", en: "Knee arthroscopy", tr: "Diz artroskopisi" },
    },
    {
      code: "MENISCUS",
      name: { ar: "إصلاح الغضروف الهلالي", en: "Meniscus repair", tr: "Menisküs tamiri" },
    },
    {
      code: "ACL",
      name: {
        ar: "إعادة بناء الرباط الصليبي الأمامي",
        en: "ACL reconstruction",
        tr: "Ön çapraz bağ (ÖÇB) rekonstrüksiyonu",
      },
    },
    {
      code: "ARTHRO-SHLDR",
      name: { ar: "تنظير الكتف", en: "Shoulder arthroscopy", tr: "Omuz artroskopisi" },
    },
    {
      code: "ROTATOR-CUFF",
      name: { ar: "إصلاح الكفة المدورة", en: "Rotator cuff repair", tr: "Rotator manşet tamiri" },
    },
    {
      code: "TKR",
      name: {
        ar: "تبديل مفصل الركبة الكامل",
        en: "Total knee replacement",
        tr: "Total diz protezi",
      },
    },
    {
      code: "THR",
      name: {
        ar: "تبديل مفصل الورك الكامل",
        en: "Total hip replacement",
        tr: "Total kalça protezi",
      },
    },
    {
      code: "HEMI-HIP",
      name: {
        ar: "تبديل نصف مفصل الورك",
        en: "Hip hemiarthroplasty",
        tr: "Kalça hemiartroplastisi",
      },
    },
    {
      code: "CTR",
      name: { ar: "تحرير النفق الرسغي", en: "Carpal tunnel release", tr: "Karpal tünel gevşetme" },
    },
    {
      code: "TRIGGER-REL",
      name: {
        ar: "تحرير الإصبع الزنادية",
        en: "Trigger finger release",
        tr: "Tetik parmak gevşetme",
      },
    },
    {
      code: "DEQUERVAIN",
      name: { ar: "تحرير دي كيرفان", en: "De Quervain release", tr: "De Quervain gevşetme" },
    },
    {
      code: "GANGLION",
      name: {
        ar: "استئصال كيس عقدي",
        en: "Ganglion cyst excision",
        tr: "Ganglion kisti eksizyonu",
      },
    },
    { code: "TENDON-REP", name: { ar: "إصلاح وتر", en: "Tendon repair", tr: "Tendon tamiri" } },
    {
      code: "ACHILLES",
      name: { ar: "إصلاح وتر أخيل", en: "Achilles tendon repair", tr: "Aşil tendonu tamiri" },
    },
    {
      code: "HALLUX",
      name: {
        ar: "تصحيح انحراف إبهام القدم",
        en: "Hallux valgus correction",
        tr: "Halluks valgus düzeltme",
      },
    },
    {
      code: "DISCECTOMY",
      name: { ar: "استئصال الديسك القطني", en: "Lumbar discectomy", tr: "Lomber diskektomi" },
    },
    {
      code: "HW-REMOVAL",
      name: { ar: "إزالة الصفائح والمسامير", en: "Hardware removal", tr: "İmplant çıkarma" },
    },
  ],

  lookups: {
    [LOOKUP_LIST.APPOINTMENT_TYPE]: [
      { code: "cast_check", name: { ar: "فحص الجبس", en: "Cast check", tr: "Alçı kontrolü" } },
      { code: "cast_removal", name: { ar: "فك الجبس", en: "Cast removal", tr: "Alçı çıkarma" } },
      {
        code: "post_op",
        name: {
          ar: "مراجعة بعد العملية",
          en: "Post-operative review",
          tr: "Ameliyat sonrası kontrol",
        },
      },
      {
        code: "injection",
        name: { ar: "حقنة مفصل", en: "Joint injection", tr: "Eklem enjeksiyonu" },
      },
    ],

    [LOOKUP_LIST.ATTACHMENT_TYPE]: [
      { code: "xray", name: { ar: "صورة أشعة X-ray", en: "X-ray", tr: "Röntgen" } },
      { code: "mri", name: { ar: "رنين مغناطيسي MRI", en: "MRI", tr: "MR" } },
      { code: "ct", name: { ar: "تصوير طبقي CT", en: "CT scan", tr: "BT taraması" } },
      { code: "dexa", name: { ar: "فحص كثافة العظام DEXA", en: "DEXA scan", tr: "DEXA taraması" } },
      { code: "ultrasound", name: { ar: "ألتراساوند", en: "Ultrasound", tr: "Ultrason" } },
      {
        code: "operative_report",
        name: { ar: "تقرير عملية", en: "Operative report", tr: "Ameliyat raporu" },
      },
    ],

    [LOOKUP_LIST.FREQUENT_DRUG]: [
      drug("Paracetamol 500 mg", "Parasetamol 500 mg", { perDose: 2, timesPerDay: 3, days: 5 }),
      drug(
        "Ibuprofen 400 mg",
        "İbuprofen 400 mg",
        { perDose: 1, timesPerDay: 3, days: 5 },
        "بعد الأكل",
      ),
      drug(
        "Diclofenac sodium 50 mg",
        "Diklofenak sodyum 50 mg",
        { perDose: 1, timesPerDay: 2, days: 5 },
        "بعد الأكل",
      ),
      drug(
        "Naproxen 500 mg",
        "Naproksen 500 mg",
        { perDose: 1, timesPerDay: 2, days: 7 },
        "بعد الأكل",
      ),
      drug("Celecoxib 200 mg", "Selekoksib 200 mg", { perDose: 1, timesPerDay: 1, days: 10 }),
      drug("Etoricoxib 90 mg", "Etorikoksib 90 mg", { perDose: 1, timesPerDay: 1, days: 7 }),
      drug(
        "Meloxicam 15 mg",
        "Meloksikam 15 mg",
        { perDose: 1, timesPerDay: 1, days: 10 },
        "بعد الأكل",
      ),
      drug(
        "Tramadol 50 mg",
        "Tramadol 50 mg",
        { perDose: 1, timesPerDay: 2, days: 3 },
        "عند اللزوم للألم الشديد",
      ),
      drug("Orphenadrine 35 mg + Paracetamol 450 mg", "Orfenadrin 35 mg + Parasetamol 450 mg", {
        perDose: 1,
        timesPerDay: 3,
        days: 5,
      }),
      drug("Thiocolchicoside 4 mg", "Tiyokolşikosid 4 mg", { perDose: 1, timesPerDay: 2, days: 5 }),
      drug("Methocarbamol 750 mg", "Metokarbamol 750 mg", { perDose: 1, timesPerDay: 3, days: 5 }),
      drug("Pregabalin 75 mg", "Pregabalin 75 mg", { perDose: 1, timesPerDay: 2, days: 30 }),
      drug("Gabapentin 300 mg", "Gabapentin 300 mg", { perDose: 1, timesPerDay: 3, days: 30 }),
      drug("Calcium 600 mg + Vitamin D3", "Kalsiyum 600 mg + D3 vitamini", {
        perDose: 1,
        timesPerDay: 2,
        days: 90,
      }),
      drug(
        "Vitamin D3 50,000 IU",
        "D3 vitamini 50.000 IU",
        { perDose: 1, days: 56 },
        "مرة واحدة في الأسبوع",
      ),
      drug(
        "Alendronate 70 mg",
        "Alendronat 70 mg",
        { perDose: 1, days: 84 },
        "مرة في الأسبوع على معدة فارغة مع كوب ماء، والبقاء واقفاً نصف ساعة",
      ),
      drug("Glucosamine + Chondroitin", "Glukozamin + Kondroitin", {
        perDose: 1,
        timesPerDay: 2,
        days: 90,
      }),
      drug(
        "Omeprazole 20 mg",
        "Omeprazol 20 mg",
        { perDose: 1, timesPerDay: 1, days: 10 },
        "قبل الفطور، لحماية المعدة مع المسكنات",
      ),
      drug(
        "Enoxaparin 40 mg",
        "Enoksaparin 40 mg",
        { perDose: 1, timesPerDay: 1, days: 14 },
        "حقنة تحت الجلد للوقاية من الجلطات",
      ),
      drug("Cefuroxime 500 mg", "Sefuroksim 500 mg", { perDose: 1, timesPerDay: 2, days: 7 }),
      drug(
        "Diclofenac gel 1%",
        "Diklofenak jel %1",
        { timesPerDay: 3, days: 10 },
        "يدهن موضعياً على مكان الألم",
      ),
    ],

    [LOOKUP_LIST.DRUG_INSTRUCTION]: [
      {
        code: "apply_locally",
        name: {
          ar: "يدهن موضعياً على مكان الألم",
          en: "Apply to the painful area",
          tr: "Ağrılı bölgeye sürülür",
        },
      },
      {
        code: "once_weekly_upright",
        name: {
          ar: "مرة في الأسبوع على معدة فارغة، والبقاء واقفاً نصف ساعة",
          en: "Once a week on an empty stomach, stay upright for half an hour",
          tr: "Haftada bir kez aç karnına, ardından yarım saat dik durulur",
        },
      },
      {
        code: "ice_after",
        name: {
          ar: "كمادات ثلج بعد الحقنة",
          en: "Ice packs after the injection",
          tr: "Enjeksiyondan sonra buz uygulaması",
        },
      },
    ],

    [LOOKUP_LIST.ITEM_CATEGORY]: [
      {
        code: "casting",
        name: { ar: "مواد التجبير", en: "Casting materials", tr: "Alçı malzemeleri" },
      },
      {
        code: "orthoses",
        name: { ar: "الجبائر والدعامات", en: "Splints and braces", tr: "Ateller ve ortezler" },
      },
      {
        code: "injectables",
        name: { ar: "مواد الحقن", en: "Injectables", tr: "Enjeksiyonluk ürünler" },
      },
    ],
  },
};
