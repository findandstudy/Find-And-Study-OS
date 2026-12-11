"""Prepare the highest-traffic archive articles for the staging reading layout."""

from urllib.parse import urlsplit

from lxml import html

from legacy_site_capture import priority
from legacy_site_prepare import clean


EDITORIAL_KINDS = {"guide", "blog", "service", "page"}
CATALOGUE_TYPES = {"Üniversite", "Program", "Ülke", "Şehir"}
# The legacy inventory labels this outreach initiative as Program.
OUTREACH_ARTICLES = {"/tr/kampus-elcisi-tr/", "/tr/kampus-elcisi/"}
READING_LABELS = {
    "ar": ("في هذه الصفحة", "استكشف البرامج", "تواصل مع فريقنا"),
    "az": ("Bu səhifədə", "Proqramlara baxın", "Komandamızla əlaqə saxlayın"),
    "en": ("On this page", "Explore programs", "Talk to our team"),
    "fr": ("Sur cette page", "Voir les programmes", "Contactez notre équipe"),
    "ru": ("На этой странице", "Посмотреть программы", "Связаться с нашей командой"),
    "tr": ("Bu sayfada", "Programları inceleyin", "Ekibimizle görüşün"),
}
VISA_INTROS = {
    "ar": "تعرّف على خطاب القبول وخطوات التقديم للحصول على تأشيرة الطالب في تركيا.",
    "az": "Türkiyədə təhsil üçün qəbul məktubundan tələbə vizası müraciətinədək olan addımları öyrənin.",
    "en": "Follow the steps from receiving a university acceptance letter to preparing your student visa application for Türkiye.",
    "fr": "Suivez les étapes, de la réception de la lettre d’admission à la préparation de votre demande de visa étudiant en Turquie.",
    "tr": "Kabul mektubunu aldıktan sonra öğrenci vizesi için izleyeceğiniz adımları ve hazırlayacağınız belgeleri inceleyin.",
}
VISA_NATIONALITY_LABELS = {
    "az": "Vətəndaşlığa görə viza məlumatı",
    "fr": "Informations sur les visas par nationalité",
}


def select_priority_articles(kinds, inventory, count: int, *, reviewed_paths: list[str] | None = None) -> set[str]:
    candidates = {
        path for path, kind in kinds.items()
        if kind in EDITORIAL_KINDS and path in inventory
        and (inventory[path]["type"] not in CATALOGUE_TYPES or path in OUTREACH_ARTICLES)
    }
    if reviewed_paths is not None:
        if not isinstance(reviewed_paths, list) or not reviewed_paths or not all(
            isinstance(path, str) and path in candidates for path in reviewed_paths
        ):
            raise ValueError("The reviewed selection contains a path outside the editorial scope")
        selected = set(reviewed_paths)
        if len(selected) != len(reviewed_paths):
            raise ValueError("The reviewed selection contains duplicate paths")
        return selected
    ranked = sorted((path for path in candidates if priority(inventory[path])[0] > 0),
                    key=lambda path: (*(-value for value in priority(inventory[path])), path))
    if count < 0 or count > len(ranked):
        raise ValueError("The requested number of eligible editorial pages is unavailable")
    return set(ranked[:count])


def prepare_priority_article(content, path: str, kind: str, locale: str, description: str, action: dict | None):
    contents_label, programs_label, contact_label = READING_LABELS.get(locale, READING_LABELS["en"])
    intro = VISA_INTROS.get(locale, description) if "student-visa-and-acceptance-letter" in path else description
    if kind == "service":
        contact_locale = "tr" if locale == "az" else locale
        action = {"href": f"/{contact_locale}/contact#contact-form", "label": contact_label}
    elif action and action["href"].endswith("/programs"):
        action = {**action, "label": programs_label}
    elif path == "/become-an-agent/" and action:
        action = {**action, "label": "Apply to become a partner"}

    sections = []
    reserved = {node.get("id") for node in content.xpath(".//*[@id]")}
    used = set()
    preceding_heading = ""
    for node in content.iterdescendants():
        if node.tag in {"h2", "h3"}:
            preceding_heading = clean(node.text_content(), 200)
            if not preceding_heading or len(sections) >= 40:
                continue
            identifier = node.get("id", "")
            if not identifier or identifier in used or len(identifier) > 120 or not all(
                char.isalnum() or char in "_:.-" for char in identifier
            ):
                identifier = f"guide-section-{len(sections) + 1}"
                while identifier in reserved or identifier in used:
                    identifier += "-section"
                node.set("id", identifier)
            used.add(identifier)
            sections.append({"id": identifier, "title": preceding_heading})
        elif node.tag == "a" and preceding_heading and urlsplit(node.get("href", "")).path.lower().endswith(".pdf"):
            if not clean(node.text_content()) and not node.xpath(".//img[@alt and @alt!='']"):
                node.text = f"{preceding_heading} (PDF)"

    # Preserve the article's answer text while replacing old tab controls.
    answers = {node.get("id"): node for node in content.xpath('.//div[starts-with(@id,"elementor-tab-content-")]')}
    for title in content.xpath('.//div[starts-with(@id,"elementor-tab-title-")]'):
        suffix = title.get("id").removeprefix("elementor-tab-title-")
        answer = answers.get(f"elementor-tab-content-{suffix}")
        if answer is None:
            continue
        question = clean(title.text_content())
        if not question or not clean(answer.text_content()):
            continue
        label = answer.getprevious()
        paired = label is title
        if not paired and (label is None or label.get("id") or clean(label.text_content()) != question):
            continue
        disclosure = html.Element("details", attrib={"class": "priority-article-faq"})
        summary = html.Element("summary", id=title.get("id"))
        summary.text = question
        disclosure.append(summary)
        label.getparent().replace(label, disclosure)
        disclosure.append(answer)
        if not paired:
            disclosure.set("open", "")
            title.drop_tree()

    if "student-visa-and-acceptance-letter" in path and locale in VISA_NATIONALITY_LABELS:
        for country_list in content.xpath(".//div[count(p) >= 100 and count(p) = count(*)]"):
            disclosure = html.Element("details", attrib={"class": "priority-article-faq"})
            summary = html.Element("summary")
            summary.text = VISA_NATIONALITY_LABELS[locale]
            disclosure.append(summary)
            country_list.getparent().replace(country_list, disclosure)
            disclosure.append(country_list)

    for placeholder in content.xpath('.//*[starts-with(@id,"wpforms-") or @id="preloader"]'):
        if not clean(placeholder.text_content()) and not placeholder.xpath(".//a | .//img"):
            placeholder.drop_tree()
    return {"intro": intro, "contentsLabel": contents_label, "sections": sections}, action
