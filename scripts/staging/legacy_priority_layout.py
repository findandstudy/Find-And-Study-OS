"""Editorial treatments for the reviewed staging archive pages."""

from lxml import html, etree

from legacy_site_prepare import clean


PROFILES = {
    "/tr/kampus-elcisi/": ("outreach", (6, 14, 17, 22)),
    "/istanbul-aydin-universitesi-2026-2027-uluslararasi-ogrenci-basvuru-rehberi/": ("admissions", (1, 2, 3, 4)),
    "/fr/possibilites-demploi-pour-les-etudiants-etrangers-en-turquie/": ("work", (1, 2)),
    "/en/tomer/": ("language", (1,)),
    "/en/ales/": ("exam", (1, 2, 3, 4)),
    "/az/ales/": ("exam", (1,)),
    "/ru/ales/": ("exam", (1,)),
    "/ru/sat/": ("exam", (1, 2, 3, 4)),
    "/en/yos/": ("exam", (1, 2, 3, 4)),
    "/az/yos/": ("exam", (1, 2, 3, 4)),
    "/fr/yos/": ("exam", (1, 2, 3, 4)),
    "/ru/yos/": ("exam", (1, 2, 3, 4)),
    "/ar/student-visa-and-acceptance-letter/": ("visa", (3, 4, 5, 6)),
    "/az/student-visa-and-acceptance-letter/": ("visa", (3, 4, 5, 6)),
    "/en/student-visa-and-acceptance-letter/": ("visa", (3, 4, 5, 6)),
    "/fr/student-visa-and-acceptance-letter/": ("visa", (3, 4, 5, 6)),
    "/tr/student-visa-and-acceptance-letter/": ("visa", (3, 4, 5, 6)),
    "/en/study-in-turkey-2027-preview/": ("admissions", (1, 2, 4, 6)),
    "/study-in-turkey-from-pakistan/": ("admissions", (1, 3, 4, 6)),
    "/cheapest-universities-in-turkey/": ("cost", (2, 3, 4, 5)),
}

JUMP_LABEL = {
    "ar": "انتقل إلى القسم", "az": "Bölməyə keç", "en": "Jump to a section",
    "fr": "Accéder à une section", "ru": "Перейти к разделу", "tr": "Bölüme git",
}

CAMPUS_COUNTER_LABELS = {"Aktif Kampüs Elçisi", "Üniversite", "Yardım Edilen Öğrenci", "Ülke"}

CAMPUS_GROUPS = (
    ("highlights", (3, 4, 5)),
    ("benefits", (7, 8, 9)),
    ("benefits", (10, 11, 12)),
    ("requirements", (15, 16)),
    ("steps", (18, 19, 20, 21)),
    ("testimonials", (24, 25, 26)),
)


def mark_card_group(headings, section_numbers, kind):
    targets = [headings[number] for number in section_numbers]
    for parent in targets[0].iterancestors():
        cards = [child for child in parent if any(heading in child.iter() for heading in targets)]
        if len(cards) != len(targets):
            continue
        if len(parent) != len(cards):
            positions = [parent.index(card) for card in cards]
            if parent.tag != "div" or positions != list(range(positions[0], positions[0] + len(cards))):
                continue
            group = etree.Element("div")
            parent.insert(positions[0], group)
            for card in cards:
                group.append(card)
            parent = group
        parent.set("data-reading-cards", kind)
        for card in cards:
            card.set("data-reading-card", "")
        return
    raise ValueError(f"Could not identify the campus {kind} cards")


def style_reading_body(root, path):
    if path != "/tr/kampus-elcisi/":
        return
    article, = root.xpath('.//article[@class="priority-article-content"]')
    headings = {int(node.get("id").rsplit("-", 1)[-1]): node
                for node in article.xpath('.//*[starts-with(@id,"guide-section-")]')
                if node.get("id").rsplit("-", 1)[-1].isdigit()}
    for kind, numbers in CAMPUS_GROUPS:
        mark_card_group(headings, numbers, kind)
    for number, kind in (
        (2, "overview"), (6, "heading"), (14, "heading"), (17, "heading"),
        (22, "faq"), (23, "quotes"), (28, "action"),
    ):
        section = next(headings[number].iterancestors("section"))
        section.set("data-reading-chapter", kind)
    faq = next(headings[22].iterancestors("section"))
    for disclosure in faq.xpath('.//details[@class="priority-article-faq"]'):
        disclosure.attrib.pop("open", None)
    action = next(headings[28].iterancestors("section"))
    if not action.xpath('.//a[@class="priority-reading-body-action"]'):
        main_action, = root.xpath('.//div[@class="priority-article-intro"]/a')
        etree.SubElement(action, "a", {
            "class": "priority-reading-body-action",
            "href": main_action.get("href"),
        }).text = clean(main_action.text_content())


def hide_uninitialised_campus_counters(article):
    for counter in article.xpath('.//div[count(*)=3 and count(span)=3]'):
        if [clean(child.text_content()) for child in counter] != ["", "0", "+"]:
            continue
        row = counter.getparent()
        if row is None or row.tag != "div" or len(row) != 2:
            continue
        if clean(row[0].text_content()) not in CAMPUS_COUNTER_LABELS or row.xpath(".//a | .//img | .//*[@id]"):
            continue
        row.set("hidden", "")


def topics_for(article, reading, path, indexes):
    headings = {node.get("id"): node for node in article.xpath(".//h2[@id] | .//h3[@id] | .//h4[@id]")}
    sections = reading["sections"]
    if not sections and path.startswith("/fr/possibilites-demploi"):
        seen = {node.get("id") for node in article.xpath(".//*[@id]")}
        for pos, heading in enumerate(article.xpath(".//h4"), start=1):
            identifier = heading.get("id") or f"reading-work-topic-{pos}"
            if identifier in seen and heading.get("id") != identifier:
                raise ValueError(f"Duplicate work guide anchor: {identifier}")
            heading.set("id", identifier)
            headings[identifier] = heading
        sections = [{"id": identifier} for identifier in headings]
    if any(index > len(sections) or sections[index - 1]["id"] not in headings for index in indexes):
        raise ValueError(f"Reviewed section missing from {path}")
    return [(sections[index - 1]["id"], headings[sections[index - 1]["id"]]) for index in indexes]


def redesign_reading_article(root, payload) -> bool:
    path = payload["path"]
    if path not in PROFILES:
        return False
    layout, indexes = PROFILES[path]
    shell, = root.xpath('.//div[@class="priority-article"]')
    if shell.get("data-reading-treatment"):
        return True
    header, = shell.xpath('./section[@class="public-page-header"]')
    grid, = shell.xpath('./div[@class="priority-article-grid"]')
    intro, = grid.xpath('./div[@class="priority-article-intro"]')
    article, = grid.xpath('./article[@class="priority-article-content"]')
    topics = topics_for(article, payload["priorityArticle"], path, indexes)

    shell.set("data-reading-treatment", layout)
    feature = html.Element("div", {"class": "priority-reading-feature"})
    shell.insert(shell.index(header), feature)
    feature_inner = etree.SubElement(feature, "div", {"class": "priority-reading-feature-inner"})
    feature_inner.append(header)
    header.append(intro)
    covers = grid.xpath('./aside/figure[@class="priority-article-cover"]')
    if covers:
        cover = covers[0]
        feature_inner.append(cover)
        feature.set("data-cover", "true")
        for image in cover.xpath("./img"):
            image.set("loading", "eager")
    for rail in grid.xpath('./aside[@class="priority-article-rail"]'):
        if not len(rail):
            rail.drop_tree()
            grid.set("data-rail", "false")

    label = JUMP_LABEL[payload["locale"]]
    jump = html.Element("nav", {"class": "priority-reading-jump", "aria-label": label})
    grid.addprevious(jump)
    etree.SubElement(jump, "h2").text = label
    links = etree.SubElement(jump, "ol" if layout == "visa" else "ul")
    for pos, (identifier, heading) in enumerate(topics, start=1):
        link = etree.SubElement(etree.SubElement(links, "li"), "a", href=f"#{identifier}")
        if layout == "visa":
            etree.SubElement(link, "span", {"aria-hidden": "true", "class": "priority-reading-step"}).text = str(pos)
        etree.SubElement(link, "span").text = clean(heading.text_content())
        heading.set("data-reading-topic", str(pos) if layout == "visa" else "")
    if layout == "outreach":
        hide_uninitialised_campus_counters(article)
    return True
