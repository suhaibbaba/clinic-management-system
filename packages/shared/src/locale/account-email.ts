import type { LanguageCode } from "@shared/locale/languages";

export const ACCOUNT_EMAIL_KEY_PREFIX = "accountEmail";

export const PUBLIC_BOOKING_KEY_PREFIX = "publicBooking";

export interface AccountEmailMessage {
  readonly subject: string;
  readonly heading: string;
  readonly greeting: string;
  readonly intro: string;
  readonly validity: string;
  readonly action?: string;
  readonly footer: string;
}

export interface AccountEmailStrings {
  readonly activate: AccountEmailMessage;
  readonly reset: AccountEmailMessage;
  readonly loginCode: AccountEmailMessage;
}

export const ACCOUNT_EMAIL_STRINGS: Readonly<Record<LanguageCode, AccountEmailStrings>> = {
  ar: {
    activate: {
      subject: "تفعيل حسابك في {{clinic}}",
      heading: "تفعيل الحساب",
      greeting: "مرحباً {{name}},",
      intro: "تم إنشاء حساب لك في {{clinic}}. اختر كلمة المرور الخاصة بك لتتمكن من الدخول.",
      validity: "الرابط صالح لمدة {{hours}} ساعة.",
      action: "تفعيل الحساب",
      footer: "إذا لم تكن تتوقع هذه الرسالة، تجاهلها ولن يتم إنشاء أي كلمة مرور.",
    },
    reset: {
      subject: "إعادة تعيين كلمة المرور — {{clinic}}",
      heading: "إعادة تعيين كلمة المرور",
      greeting: "مرحباً {{name}},",
      intro: "وصلنا طلب لإعادة تعيين كلمة المرور لحسابك في {{clinic}}.",
      validity: "الرابط صالح لمدة {{hours}} ساعة.",
      action: "تعيين كلمة مرور جديدة",
      footer: "إذا لم تطلب ذلك، تجاهل هذه الرسالة — كلمة المرور الحالية تبقى كما هي.",
    },
    loginCode: {
      subject: "رمز الدخول إلى {{clinic}}",
      heading: "رمز الدخول",
      greeting: "مرحباً {{name}},",
      intro: "استخدم هذا الرمز للدخول إلى حسابك في {{clinic}}.",
      validity: "الرمز صالح لمدة {{minutes}} دقائق ولمرة واحدة فقط.",
      footer: "إذا لم تطلب هذا الرمز، تجاهل هذه الرسالة — لا أحد يستطيع الدخول دونه.",
    },
  },
  en: {
    activate: {
      subject: "Activate your account at {{clinic}}",
      heading: "Activate your account",
      greeting: "Hello {{name}},",
      intro: "An account has been created for you at {{clinic}}. Choose your password to sign in.",
      validity: "The link is valid for {{hours}} hours.",
      action: "Activate account",
      footer: "If you were not expecting this email, ignore it and no password will be set.",
    },
    reset: {
      subject: "Reset your password — {{clinic}}",
      heading: "Reset your password",
      greeting: "Hello {{name}},",
      intro: "We received a request to reset the password of your account at {{clinic}}.",
      validity: "The link is valid for {{hours}} hours.",
      action: "Set a new password",
      footer:
        "If you did not ask for this, ignore this email — your current password stays as it is.",
    },
    loginCode: {
      subject: "Your sign-in code for {{clinic}}",
      heading: "Sign-in code",
      greeting: "Hello {{name}},",
      intro: "Use this code to sign in to your account at {{clinic}}.",
      validity: "The code is valid for {{minutes}} minutes and works once.",
      footer:
        "If you did not ask for this code, ignore this email — nobody can sign in without it.",
    },
  },
  tr: {
    activate: {
      subject: "{{clinic}} hesabınızı etkinleştirin",
      heading: "Hesabı etkinleştir",
      greeting: "Merhaba {{name}},",
      intro:
        "{{clinic}} için sizin adınıza bir hesap oluşturuldu. Giriş yapmak için şifrenizi belirleyin.",
      validity: "Bağlantı {{hours}} saat geçerlidir.",
      action: "Hesabı etkinleştir",
      footer: "Bu e-postayı beklemiyorsanız dikkate almayın; hiçbir şifre belirlenmeyecektir.",
    },
    reset: {
      subject: "Şifre sıfırlama — {{clinic}}",
      heading: "Şifre sıfırlama",
      greeting: "Merhaba {{name}},",
      intro: "{{clinic}} hesabınızın şifresini sıfırlama talebi aldık.",
      validity: "Bağlantı {{hours}} saat geçerlidir.",
      action: "Yeni şifre belirle",
      footer:
        "Bu talebi siz yapmadıysanız bu e-postayı dikkate almayın; mevcut şifreniz aynı kalır.",
    },
    loginCode: {
      subject: "{{clinic}} giriş kodunuz",
      heading: "Giriş kodu",
      greeting: "Merhaba {{name}},",
      intro: "{{clinic}} hesabınıza giriş yapmak için bu kodu kullanın.",
      validity: "Kod {{minutes}} dakika geçerlidir ve yalnızca bir kez kullanılabilir.",
      footer:
        "Bu kodu siz istemediyseniz bu e-postayı dikkate almayın; kod olmadan kimse giriş yapamaz.",
    },
  },
};

export function fillPlaceholders(
  text: string,
  vars: Readonly<Record<string, string | number>>,
): string {
  return text.replaceAll(/\{\{(\w+)\}\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}
