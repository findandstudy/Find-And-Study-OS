export const DEMONYM_TO_COUNTRY: Record<string, string> = {
  "Afghan": "Afghanistan", "Albanian": "Albania", "Algerian": "Algeria", "American": "United States",
  "Andorran": "Andorra", "Angolan": "Angola", "Antiguan": "Antigua and Barbuda", "Argentine": "Argentina",
  "Armenian": "Armenia", "Australian": "Australia", "Austrian": "Austria", "Azerbaijani": "Azerbaijan",
  "Bahamian": "Bahamas", "Bahraini": "Bahrain", "Bangladeshi": "Bangladesh", "Barbadian": "Barbados",
  "Belarusian": "Belarus", "Belgian": "Belgium", "Belizean": "Belize", "Beninese": "Benin",
  "Bhutanese": "Bhutan", "Bolivian": "Bolivia", "Bosnian": "Bosnia and Herzegovina",
  "Botswanan": "Botswana", "Brazilian": "Brazil", "Bruneian": "Brunei", "Bulgarian": "Bulgaria",
  "Burkinabe": "Burkina Faso", "Burmese": "Myanmar", "Burundian": "Burundi",
  "Cabo Verdean": "Cabo Verde", "Cambodian": "Cambodia", "Cameroonian": "Cameroon",
  "Canadian": "Canada", "Central African": "Central African Republic", "Chadian": "Chad", "Chilean": "Chile",
  "Chinese": "China", "Colombian": "Colombia", "Comorian": "Comoros", "Congolese": "Congo",
  "Costa Rican": "Costa Rica", "Croatian": "Croatia", "Cuban": "Cuba", "Cypriot": "Cyprus",
  "Czech": "Czech Republic", "Danish": "Denmark", "Djiboutian": "Djibouti",
  "Dominican": "Dominican Republic", "Dutch": "Netherlands",
  "East Timorese": "East Timor", "Ecuadorian": "Ecuador",
  "Egyptian": "Egypt", "Emirati": "United Arab Emirates",
  "Equatorial Guinean": "Equatorial Guinea", "Eritrean": "Eritrea", "Estonian": "Estonia",
  "Eswatini": "Eswatini", "Ethiopian": "Ethiopia",
  "Fijian": "Fiji", "Filipino": "Philippines", "Finnish": "Finland", "French": "France",
  "Gabonese": "Gabon", "Gambian": "Gambia", "Georgian": "Georgia", "German": "Germany",
  "Ghanaian": "Ghana", "Greek": "Greece", "Grenadian": "Grenada", "Guatemalan": "Guatemala",
  "Guinean": "Guinea", "Guyanese": "Guyana", "Haitian": "Haiti", "Honduran": "Honduras",
  "Hungarian": "Hungary", "Icelandic": "Iceland", "Indian": "India", "Indonesian": "Indonesia",
  "Iranian": "Iran", "Iraqi": "Iraq", "Irish": "Ireland", "Israeli": "Israel", "Italian": "Italy",
  "Ivorian": "Ivory Coast", "Jamaican": "Jamaica", "Japanese": "Japan",
  "Jordanian": "Jordan", "Kazakh": "Kazakhstan", "Kenyan": "Kenya", "Kiribati": "Kiribati",
  "Kosovar": "Kosovo", "Kuwaiti": "Kuwait", "Kyrgyz": "Kyrgyzstan", "Lao": "Laos",
  "Latvian": "Latvia", "Lebanese": "Lebanon", "Liberian": "Liberia", "Libyan": "Libya",
  "Liechtenstein": "Liechtenstein", "Lithuanian": "Lithuania", "Luxembourgish": "Luxembourg",
  "Malagasy": "Madagascar", "Malawian": "Malawi", "Malaysian": "Malaysia", "Maldivian": "Maldives",
  "Malian": "Mali", "Maltese": "Malta", "Marshallese": "Marshall Islands", "Mauritanian": "Mauritania",
  "Mauritian": "Mauritius", "Mexican": "Mexico", "Micronesian": "Micronesia", "Moldovan": "Moldova",
  "Monacan": "Monaco", "Mongolian": "Mongolia", "Montenegrin": "Montenegro", "Moroccan": "Morocco",
  "Mozambican": "Mozambique", "Namibian": "Namibia", "Nauruan": "Nauru", "Nepali": "Nepal",
  "New Zealander": "New Zealand", "Nicaraguan": "Nicaragua", "Nigerian": "Nigeria", "Nigerien": "Niger",
  "North Korean": "North Korea", "North Macedonian": "North Macedonia", "Norwegian": "Norway",
  "Omani": "Oman", "Pakistani": "Pakistan", "Palauan": "Palau", "Palestinian": "Palestine",
  "Panamanian": "Panama", "Papua New Guinean": "Papua New Guinea", "Paraguayan": "Paraguay",
  "Peruvian": "Peru", "Polish": "Poland", "Portuguese": "Portugal", "Qatari": "Qatar",
  "Romanian": "Romania", "Russian": "Russia", "Rwandan": "Rwanda",
  "Saint Kitts and Nevis": "Saint Kitts and Nevis", "Saint Lucian": "Saint Lucia",
  "Salvadoran": "El Salvador", "Samoan": "Samoa", "San Marinese": "San Marino",
  "Sao Tomean": "São Tomé and Príncipe", "Saudi": "Saudi Arabia", "Senegalese": "Senegal",
  "Serbian": "Serbia", "Seychellois": "Seychelles", "Sierra Leonean": "Sierra Leone",
  "Singaporean": "Singapore", "Slovak": "Slovakia", "Slovenian": "Slovenia",
  "Solomon Islander": "Solomon Islands", "Somali": "Somalia", "South African": "South Africa",
  "South Korean": "South Korea", "South Sudanese": "South Sudan",
  "Spanish": "Spain", "Sri Lankan": "Sri Lanka", "Sudanese": "Sudan", "Surinamese": "Suriname",
  "Swedish": "Sweden", "Swiss": "Switzerland", "Syrian": "Syria", "Tajik": "Tajikistan",
  "Tanzanian": "Tanzania", "Thai": "Thailand", "Togolese": "Togo", "Tongan": "Tonga",
  "Trinidadian": "Trinidad and Tobago", "Tunisian": "Tunisia", "Turkish": "Turkey",
  "Turkmen": "Turkmenistan", "Tuvaluan": "Tuvalu", "Ugandan": "Uganda", "Ukrainian": "Ukraine",
  "Uruguayan": "Uruguay", "Uzbek": "Uzbekistan", "Vanuatuan": "Vanuatu", "Venezuelan": "Venezuela",
  "Vietnamese": "Vietnam", "Yemeni": "Yemen", "Zambian": "Zambia", "Zimbabwean": "Zimbabwe",
  "British": "United Kingdom",
};

export function normalizeNationality(value: string, countryList?: string[]): string {
  if (!value) return value;
  const trimmed = value.trim();

  if (countryList && countryList.length > 0) {
    if (countryList.includes(trimmed)) return trimmed;
    const exactCountry = DEMONYM_TO_COUNTRY[trimmed];
    if (exactCountry && countryList.includes(exactCountry)) return exactCountry;
    const lower = trimmed.toLowerCase();
    for (const [demonym, country] of Object.entries(DEMONYM_TO_COUNTRY)) {
      if (demonym.toLowerCase() === lower && countryList.includes(country)) return country;
    }
    for (const c of countryList) {
      if (c.toLowerCase() === lower) return c;
    }
    return trimmed;
  }

  const mapped = Object.hasOwn(DEMONYM_TO_COUNTRY, trimmed) ? DEMONYM_TO_COUNTRY[trimmed] : undefined;
  if (mapped) return mapped;
  const lower = trimmed.toLowerCase();
  for (const [demonym, country] of Object.entries(DEMONYM_TO_COUNTRY)) {
    if (demonym.toLowerCase() === lower) return country;
  }
  return trimmed;
}

export const FALLBACK_COUNTRIES = Object.values(DEMONYM_TO_COUNTRY).sort();

export type NationalityCatalogCountry = { name: string; code: string };
const countryAliases: Record<string,string> = {
  turkiye:"turkey", "republic of turkey":"turkey", "republic of turkiye":"turkey",
  "czech republic":"czechia", "united states of america":"united states",
  "russian federation":"russia", "viet nam":"vietnam", "iran islamic republic of":"iran",
};
function nationalityNameKey(value:string):string {
  const key=value.normalize("NFKD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[’']/g,"").replace(/\s+/g," ").trim();
  return Object.hasOwn(countryAliases,key)?countryAliases[key]:key;
}

/** Uses the person's nationality field and explicit catalog names/codes. Never phone, residence or agent data. */
export function nationalityCodeFromCatalog(raw:unknown,countries:readonly NationalityCatalogCountry[]):string|null {
  if(typeof raw!=="string"||!raw.trim()||raw.length>160||!Array.isArray(countries)||countries.length>500)return null;
  const valid=countries.filter(row=>row&&typeof row.name==="string"&&row.name.trim().length>0&&row.name.length<=160&&typeof row.code==="string"&&/^[A-Z]{2}$/.test(row.code));
  const input=raw.trim(),upper=input.toUpperCase();
  const codeAlias:Record<string,string>={UK:"GB",USA:"US",UAE:"AE"};
  const code=codeAlias[upper]??upper;
  if(/^[A-Z]{2}$/.test(code)&&valid.some(row=>row.code===code))return code;
  const name=nationalityNameKey(input);
  const direct=new Set(valid.filter(row=>nationalityNameKey(row.name)===name).map(row=>row.code));
  if(direct.size===1)return [...direct][0];
  if(direct.size>1||["congolese","korean","dominican"].includes(name))return null;
  const normalized=nationalityNameKey(normalizeNationality(input));
  const matches=new Set(valid.filter(row=>nationalityNameKey(row.name)===normalized).map(row=>row.code));
  return matches.size===1?[...matches][0]:null;
}
