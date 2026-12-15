"""Generates SYNTHETIC payment screenshots for OCR tests. They imitate typical layouts of UPI apps, a bank
transfer page and a paper bill, using made-up names/IDs. Real screenshots vary; these are a regression aid,
not proof of real-world accuracy.  Run: python3 tests/fixtures/make_fixtures.py"""
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import random, os
D = "/usr/share/fonts/truetype/dejavu/"
def F(size, bold=False): return ImageFont.truetype(D + ("DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"), size)
W, H = 1080, 2000
out = os.path.dirname(os.path.abspath(__file__))

def page(bg):
    im = Image.new("RGB", (W, H), bg); return im, ImageDraw.Draw(im)
def center(d, y, text, font, fill):
    w = d.textlength(text, font=font); d.text(((W - w) / 2, y), text, font=font, fill=fill)
def row(d, y, label, value, lf, vf, lc, vc, x=70):
    d.text((x, y), label, font=lf, fill=lc); d.text((x, y + 52), value, font=vf, fill=vc)

# 1. GPay-like, light theme
im, d = page((255, 255, 255))
center(d, 150, "Google Pay", F(46, True), (60, 64, 67))
center(d, 330, "Paid to", F(44), (95, 99, 104))
center(d, 400, "ABC MEDICAL SUPPLIERS", F(58, True), (32, 33, 36))
center(d, 480, "abc@okaxis", F(44), (95, 99, 104))
center(d, 640, "\u20b95,000", F(150, True), (32, 33, 36))
center(d, 860, "Completed", F(54, True), (30, 142, 62))
center(d, 950, "15 Dec 2026, 3:45 pm", F(44), (95, 99, 104))
d.line((70, 1100, W - 70, 1100), fill=(218, 220, 224), width=3)
row(d, 1150, "UPI transaction ID", "123456789012", F(38), F(50, True), (95, 99, 104), (32, 33, 36))
row(d, 1330, "Paid from", "HDFC Bank ****1234", F(38), F(46), (95, 99, 104), (32, 33, 36))
row(d, 1510, "Your UPI ID", "priya.r@oksbi", F(38), F(46), (95, 99, 104), (32, 33, 36))
im.save(f"{out}/gpay_light.png")

# 2. PhonePe-like, dark purple theme (white text on dark)
im, d = page((38, 14, 79))
center(d, 140, "PhonePe", F(50, True), (255, 255, 255))
center(d, 300, "Payment Successful", F(56, True), (120, 230, 150))
center(d, 400, "15 Dec 2026, 03:45 PM", F(42), (200, 190, 230))
center(d, 560, "\u20b912,450.50", F(140, True), (255, 255, 255))
center(d, 780, "Paid to", F(40), (200, 190, 230))
center(d, 850, "Sri Murugan Traders", F(56, True), (255, 255, 255))
center(d, 930, "murugan.traders@ybl", F(42), (200, 190, 230))
row(d, 1150, "Transaction ID", "T2612151545223870189512", F(38), F(44, True), (200, 190, 230), (255, 255, 255))
row(d, 1330, "UTR", "612345678901", F(38), F(50, True), (200, 190, 230), (255, 255, 255))
row(d, 1510, "Debited from", "ICICI Bank XX4321", F(38), F(46), (200, 190, 230), (255, 255, 255))
im.save(f"{out}/phonepe_dark.png")

# 3. Paytm-like, pending
im, d = page((240, 248, 255))
center(d, 150, "Paytm", F(52, True), (0, 46, 110))
center(d, 360, "Payment Pending", F(56, True), (220, 140, 0))
center(d, 520, "\u20b9899.00", F(130, True), (0, 46, 110))
d.text((70, 800), "To: Anand Stationery", font=F(50, True), fill=(20, 20, 20))
d.text((70, 880), "anand.stat@paytm", font=F(44), fill=(70, 70, 70))
d.text((70, 1000), "16/12/2026 11:20 AM", font=F(44), fill=(70, 70, 70))
d.text((70, 1120), "UPI Ref No: 698765432109", font=F(46), fill=(20, 20, 20))
im.save(f"{out}/paytm_pending.png")

# 4. Bank transfer confirmation (key: value table, NEFT)
im, d = page((255, 255, 255))
d.rectangle((0, 0, W, 220), fill=(0, 74, 143))
d.text((60, 70), "State Bank of India", font=F(58, True), fill=(255, 255, 255))
d.text((60, 280), "Fund Transfer - NEFT", font=F(54, True), fill=(0, 74, 143))
d.text((60, 370), "Transaction Successful", font=F(48, True), fill=(30, 142, 62))
y = 520
for k, v in [("Beneficiary Name", "Rajan Wholesale Pharma"), ("Amount", "Rs. 25,000.00"), ("Transaction Date", "14-12-2026 16:05:33"),
             ("UTR Number", "SBIN426123456789"), ("Debit Account", "XXXXXX7788")]:
    d.text((60, y), k, font=F(40), fill=(100, 100, 100)); d.text((60, y + 55), v, font=F(48, True), fill=(20, 20, 20)); y += 170
im.save(f"{out}/bank_neft.png")

# 5. Paper bill / receipt photo-like (no UPI)
im = Image.new("RGB", (900, 1500), (250, 248, 240)); d = ImageDraw.Draw(im)
d.text((250, 60), "SRI LAKSHMI MEDICALS", font=F(48, True), fill=(20, 20, 20))
d.text((300, 130), "Cash Receipt", font=F(40), fill=(60, 60, 60))
d.text((80, 230), "Date: 13/12/2026", font=F(38), fill=(20, 20, 20))
d.text((80, 300), "Paracetamol 500mg x 10        Rs. 450.00", font=F(34), fill=(20, 20, 20))
d.text((80, 360), "Syringes 5ml x 20             Rs. 300.00", font=F(34), fill=(20, 20, 20))
d.text((80, 520), "Total Amount: Rs. 750.00", font=F(46, True), fill=(20, 20, 20))
d.text((80, 600), "Paid in cash. Thank you!", font=F(36), fill=(60, 60, 60))
im.save(f"{out}/receipt_cash.png")

# 6. Missing fields: only an amount, no UPI id, no reference, no date
im, d = page((255, 255, 255))
center(d, 700, "\u20b9300", F(140, True), (32, 33, 36))
center(d, 900, "Sent", F(50), (95, 99, 104))
im.save(f"{out}/missing_fields.png")

# 7. Unreadable: heavy blur and noise
im, d = page((235, 235, 235))
center(d, 600, "\u20b92,000", F(140, True), (60, 60, 60)); center(d, 800, "Paid to Somebody", F(54), (60, 60, 60))
im = im.filter(ImageFilter.GaussianBlur(28)); random.seed(7)
px = im.load()
for _ in range(250000):
    x, y = random.randrange(W), random.randrange(H); v = random.randrange(256); px[x, y] = (v, v, v)
im.save(f"{out}/unreadable.png")
print("fixtures written to", out)
