import fs from "node:fs";
const copy = {
  en: "Each section is scored from 0 to 95. The overall score is the arithmetic mean of the four displayed section scores.",
  tr: "Her bölüm 0-95 aralığında puanlanır. Genel puan, gösterilen dört bölüm puanının aritmetik ortalamasıdır.",
  ar: "تُقيّم كل فئة من 0 إلى 95. الدرجة الإجمالية هي المتوسط الحسابي لدرجات الفئات الأربع المعروضة.",
  bn: "প্রতিটি বিভাগের স্কোর 0 থেকে 95। সামগ্রিক স্কোর হলো প্রদর্শিত চারটি বিভাগের স্কোরের গাণিতিক গড়।",
  es: "Cada sección se puntúa de 0 a 95. La puntuación global es la media aritmética de las cuatro puntuaciones mostradas.",
  fa: "امتیاز هر بخش از 0 تا 95 است. امتیاز کل، میانگین حسابی امتیازهای چهار بخش نمایش‌داده‌شده است.",
  fr: "Chaque rubrique est notée de 0 à 95. La note globale est la moyenne arithmétique des quatre notes affichées.",
  hi: "हर खंड को 0 से 95 अंक दिए जाते हैं। कुल अंक दिखाए गए चार खंडों के अंकों का अंकगणितीय औसत है।",
  id: "Setiap bagian diberi nilai 0 hingga 95. Nilai keseluruhan adalah rata-rata aritmetika dari empat nilai bagian yang ditampilkan.",
  it: "Ogni sezione riceve un punteggio da 0 a 95. Il punteggio complessivo è la media aritmetica dei quattro punteggi mostrati.",
  kk: "Әр бөлім 0-95 аралығында бағаланады. Жалпы балл көрсетілген төрт бөлім балының арифметикалық ортасы болып табылады.",
  ko: "각 항목은 0~95점으로 평가됩니다. 전체 점수는 표시된 네 항목 점수의 산술평균입니다.",
  ky: "Ар бир бөлүк 0-95 аралыгында бааланат. Жалпы упай көрсөтүлгөн төрт бөлүктүн упайларынын арифметикалык орточосу.",
  ne: "हरेक खण्डको अङ्क 0 देखि 95 हुन्छ। समग्र अङ्क देखाइएका चार खण्डका अङ्कहरूको अङ्कगणितीय औसत हो।",
  pt: "Cada secção recebe uma pontuação de 0 a 95. A pontuação global é a média aritmética das quatro pontuações apresentadas.",
  ru: "Каждый раздел оценивается от 0 до 95. Общая оценка — среднее арифметическое четырёх показанных оценок разделов.",
  tg: "Ҳар бахш аз 0 то 95 хол мегирад. Холи умумӣ миёнаи арифметикии холҳои чор бахши нишон додашуда аст.",
  tk: "Her bölüm 0-95 aralygynda bahalandyrylýar. Umumy bal görkezilen dört bölümiň ballarynyň arifmetik ortaçasydyr.",
  uk: "Кожен розділ оцінюється від 0 до 95. Загальна оцінка є середнім арифметичним чотирьох показаних оцінок розділів.",
  ur: "ہر حصے کو 0 سے 95 تک نمبر دیے جاتے ہیں۔ مجموعی اسکور دکھائے گئے چار حصوں کے نمبروں کا حسابی اوسط ہے۔",
  uz: "Har bir boʻlim 0-95 oraligʻida baholanadi. Umumiy ball koʻrsatilgan toʻrtta boʻlim ballarining arifmetik oʻrtachasidir.",
  vi: "Mỗi mục được chấm từ 0 đến 95. Điểm tổng thể là trung bình cộng của bốn điểm mục được hiển thị.",
  zh: "每项评分范围为0至95分。总分为所显示四项评分的算术平均值。",
};
const dir = new URL("../src/lib/i18n/translations/", import.meta.url),
  shared = new URL(
    "../../../lib/api-zod/src/visaWorkflowLabels.ts",
    import.meta.url,
  );
const old = fs.readFileSync(shared, "utf8"),
  start = old.indexOf("={") + 1,
  labels = JSON.parse(old.slice(start).trim().replace(/;$/, ""));
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
if (
  files.length !== Object.keys(copy).length ||
  files.some((f) => !copy[f.slice(0, -5)])
)
  throw Error("Locale denominator changed");
for (const file of files) {
  const lang = file.slice(0, -5),
    path = new URL(file, dir),
    data = JSON.parse(fs.readFileSync(path, "utf8"));
  data.visaWorkflow.scoreMethod = copy[lang];
  labels[lang].scoreMethod = copy[lang];
  fs.writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
}
fs.writeFileSync(
  shared,
  old.slice(0, start) + JSON.stringify(labels, null, 2) + ";\n",
);
