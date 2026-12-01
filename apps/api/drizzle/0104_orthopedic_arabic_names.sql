UPDATE procedure_catalog pc
SET name = pc.name || jsonb_build_object('ar', names.ar), updated_at = now()
FROM (VALUES
  ('ORTHO-CONSULT', 'استشارة عظام'),
  ('ORTHO-FOLLOW', 'زيارة متابعة'),
  ('ORTHO-EMERG', 'زيارة عظام طارئة'),
  ('CAST-UL', 'تجبير الطرف العلوي'),
  ('CAST-LL', 'تجبير الطرف السفلي'),
  ('CAST-OFF', 'فك الجبس'),
  ('CAST-CHANGE', 'تغيير الجبس'),
  ('BACKSLAB', 'تركيب جبيرة خلفية (نصف جبس)'),
  ('SPICA', 'تركيب جبس سبايكا'),
  ('PONSETI', 'تجبير متسلسل للقدم الحنفاء (بونسيتي)'),
  ('SPLINT', 'تركيب جبيرة'),
  ('BRACE-FIT', 'تركيب دعامة'),
  ('STRAPPING', 'تضميد وتثبيت بالشريط اللاصق'),
  ('CLOSED-RED', 'رد مغلق للكسر'),
  ('DISLOC-RED', 'رد خلع المفصل'),
  ('JOINT-ASP', 'شفط سائل المفصل'),
  ('INJ-STEROID', 'حقن كورتيزون داخل المفصل'),
  ('INJ-HA', 'حقن حمض الهيالورونيك'),
  ('INJ-PRP', 'حقن البلازما الغنية بالصفائح (PRP)'),
  ('INJ-TRIGGER', 'حقن نقاط الألم'),
  ('INJ-TENDON', 'حقن غمد الوتر'),
  ('INJ-NERVE', 'حقن إحصار عصبي'),
  ('INJ-EPIDURAL', 'حقن كورتيزون فوق الجافية'),
  ('DRESSING', 'غيار على الجرح'),
  ('SUTURE', 'خياطة جرح'),
  ('DEBRIDE', 'تنظيف الجرح وإزالة الأنسجة الميتة'),
  ('I-AND-D', 'شق وتصريف'),
  ('PIN-CARE', 'العناية بمكان المسامير'),
  ('SUTURE-OFF', 'فك الغرز'),
  ('KWIRE-OFF', 'إزالة أسلاك كيرشنر'),
  ('ORIF', 'رد مفتوح وتثبيت داخلي (ORIF)'),
  ('KWIRE-FIX', 'تثبيت بأسلاك كيرشنر عبر الجلد'),
  ('IM-NAIL', 'تثبيت بمسمار نخاعي'),
  ('DHS', 'تثبيت ببرغي الورك الديناميكي'),
  ('EX-FIX', 'تركيب مثبت خارجي'),
  ('ARTHRO-KNEE', 'تنظير الركبة'),
  ('MENISCUS', 'إصلاح الغضروف الهلالي'),
  ('ACL', 'إعادة بناء الرباط الصليبي الأمامي'),
  ('ARTHRO-SHLDR', 'تنظير الكتف'),
  ('ROTATOR-CUFF', 'إصلاح الكفة المدورة'),
  ('TKR', 'تبديل مفصل الركبة الكامل'),
  ('THR', 'تبديل مفصل الورك الكامل'),
  ('HEMI-HIP', 'تبديل نصف مفصل الورك'),
  ('CTR', 'تحرير النفق الرسغي'),
  ('TRIGGER-REL', 'تحرير الإصبع الزنادية'),
  ('DEQUERVAIN', 'تحرير دي كيرفان'),
  ('GANGLION', 'استئصال كيس عقدي'),
  ('TENDON-REP', 'إصلاح وتر'),
  ('ACHILLES', 'إصلاح وتر أخيل'),
  ('HALLUX', 'تصحيح انحراف إبهام القدم'),
  ('DISCECTOMY', 'استئصال الديسك القطني'),
  ('HW-REMOVAL', 'إزالة الصفائح والمسامير')
) AS names(code, ar), specialties s
WHERE s.id = pc.specialty_id
  AND s.code = 'orthopedic'
  AND pc.code = names.code
  AND nullif(btrim(pc.name ->> 'ar'), '') IS NULL;
--> statement-breakpoint
UPDATE lookup_options lo
SET name = lo.name || jsonb_build_object('ar', names.ar), updated_at = now()
FROM (VALUES
  ('casting', 'Casting materials', 'مواد التجبير'),
  ('orthoses', 'Splints and braces', 'الجبائر والدعامات'),
  ('injectables', 'Injectables', 'مواد الحقن')
) AS names(code, shipped, ar)
WHERE lo.list_key = 'item_category'
  AND lo.code = names.code
  AND (nullif(btrim(lo.name ->> 'ar'), '') IS NULL OR lo.name ->> 'ar' = names.shipped);
