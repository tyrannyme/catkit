"""Compose real Blender renders as labeled study sheets (requires local Pillow).
Pass study names to compose only those; with none, every sheet and the palette sheet are rebuilt."""
from PIL import Image, ImageDraw, ImageFont
from pathlib import Path
import json
ROOT=Path(__file__).resolve().parents[1]/'fixtures/studies'
import subprocess
FONT=subprocess.check_output(['fc-match','-f','%{file}','sans'],text=True).strip()
font=lambda size:ImageFont.truetype(FONT,size)
metrics=json.loads((ROOT/'measurements.json').read_text())
notes={
'cart':['OPEN BED + TWO WHEELS + SHAFTS','Color ramps soften broad planks.','Rail gaps and wheel thickness are geometry.'],
'chair':['BACK OPENING + SEAT + FOUR SUPPORTS','Plain material; light describes the form.','Open spaces remain legible when small.'],
'tree':['CROWN PROFILE + SLIM TAPERED TRUNK','Two material roles; no texture needed.','Few profile rings create large flat planes.'],
'barrel':['BULGED PROFILE + TWO IRON HOOPS','One ten-sided shell; hoops are palette faces.','Extra rings only where the hoops need edges.'],
'handcart':['GAPPED PLANK BED + WHEELS + SHAFTS','Boxes and cylinders, one palette material.','Board gaps and rim thickness are geometry.']}
sources={'barrel':'CATKIT PROP','handcart':'CATKIT PROP'}
import sys
for name,m in metrics.items():
 if len(sys.argv)>1 and name not in sys.argv[1:]:continue
 sheet=Image.new('RGB',(1000,590),'#f0efeb');d=ImageDraw.Draw(sheet)
 d.text((24,18),name.upper()+' / '+sources.get(name,'KENNEY CC0 STUDY'),font=font(23),fill='#222936')
 d.text((24,52),f'{m["triangles"]} triangles  /  {m["exportVertices"]} glTF position entries  /  {m["materials"]} material(s)',font=font(15),fill='#48515d')
 for x,label in [(24,'SHADED'),(350,'ACTUAL TRIANGLE EDGES'),(700,'DISTANCE / SCREEN FOOTPRINT')]:d.text((x,95),label,font=font(13),fill='#48515d')
 for x,kind in [(8,'shaded'),(334,'wire')]:
  im=Image.open(ROOT/f'{name}-{kind}.png').convert('RGBA');sheet.paste(im,(x,112),im)
 im=Image.open(ROOT/f'{name}-shaded.png').convert('RGBA');bounds=im.getbbox();im=im.crop(bounds)
 for x,h in [(706,96),(851,48)]:
  small=im.resize((round(im.width*h/im.height),h),Image.Resampling.LANCZOS)
  sheet.paste(small,(x,200+96-h),small);d.text((x,308),f'{h}px tall',font=font(13),fill='#48515d')
 d.text((24,442),notes[name][0],font=font(17),fill='#222936')
 for i,line in enumerate(notes[name][1:]):d.text((24,476+i*25),line,font=font(16),fill='#48515d')
 d.text((24,556),'Measured imported mesh; distance examples are downsampled orthographic renders, not a game FPS benchmark.',font=font(12),fill='#606875')
 sheet.save(ROOT/f'{name}-sheet.png',optimize=True)
if len(sys.argv)>1:sys.exit()
# The original palette is shown without a scene color-management transform.
sheet=Image.new('RGB',(1000,590),'#f0efeb');d=ImageDraw.Draw(sheet)
d.text((24,18),'COLOR RAMPS / THE CART TEXTURE',font=font(23),fill='#222936')
d.text((24,55),'Original 512 x 512 sRGB map; broad value ramps, not painted wood grain.',font=font(15),fill='#48515d')
texture=Image.open(ROOT/'Textures/colormap.png').convert('RGB');sheet.paste(texture.resize((420,420)),(24,110))
for i,line in enumerate(['ONE TEXTURE, ONE MATERIAL','UVs choose a color region.','Moving a UV along the region','changes the sampled value.','','Model: wheel contour, rail gaps.','Texture: broad plank value ramps.','','Keep accents subordinate to shape.','Check strip padding at distance.']):d.text((485,118+i*32),line,font=font(17 if i==0 else 16),fill='#222936' if i==0 else '#48515d')
d.text((24,557),'Kenney Fantasy Town Kit 2.0, CC0. The helper atlas uses vertical strips; it does not copy this texture layout.',font=font(13),fill='#606875')
sheet.save(ROOT/'palette-sheet.png',optimize=True)
