"""Render the generated handout DOCX with python-docx and ReportLab (no office suite)."""
import os
import sys
from xml.sax.saxutils import escape
from docx import Document
from docx.table import Table as DocxTable
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib import colors
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, PageBreak, Table, TableStyle

font_file = os.environ.get("LISTENING_PDF_FONT", "/usr/share/fonts/truetype/arphic/uming.ttc")
if os.path.isfile(font_file):
    pdfmetrics.registerFont(TTFont("Handout", font_file, subfontIndex=0))
    font = "Handout"
else:
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    font = "STSong-Light"
body = ParagraphStyle("Body", fontName=font, fontSize=11, leading=18, spaceAfter=10, wordWrap="CJK")
heading = ParagraphStyle("Heading", parent=body, fontSize=17, leading=24, spaceBefore=12, spaceAfter=15, keepWithNext=True)
source = Document(sys.argv[1])
flow = []
for item in source.iter_inner_content():
    if isinstance(item, DocxTable):
        rows = [[Paragraph(escape(cell.text).replace("\n", "<br/>"), body) for cell in row.cells] for row in item.rows]
        table = Table(rows, colWidths=[(A4[0]-100)/len(rows[0])]*len(rows[0]), splitByRow=1, splitInRow=1)
        table.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("BOTTOMPADDING", (0, 0), (-1, -1), 8), ("LINEBELOW", (0, -1), (-1, -1), .3, colors.lightgrey)]))
        flow.extend([table, Spacer(1, 8)])
    else:
        if item._p.xpath('.//w:br[@w:type="page"]'):
            flow.append(PageBreak())
        if item.text.strip():
            style = heading if item.style and item.style.style_id == "Heading1" else body
            flow.append(Paragraph(escape(item.text).replace("\n", "<br/>"), style))

def page_number(canvas, doc):
    canvas.setFont(font, 9)
    canvas.drawCentredString(A4[0]/2, 25, str(doc.page))

SimpleDocTemplate(sys.argv[2], pagesize=A4, rightMargin=50, leftMargin=50, topMargin=50, bottomMargin=45, title=source.paragraphs[0].text).build(flow, onFirstPage=page_number, onLaterPages=page_number)
