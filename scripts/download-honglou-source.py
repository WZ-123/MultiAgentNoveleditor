from html.parser import HTMLParser
from pathlib import Path
import urllib.request, urllib.parse, hashlib, json, concurrent.futures, time, re, argparse
parser=argparse.ArgumentParser(description='下载《红楼梦》前80回作为唯一创作资料。')
parser.add_argument('output',nargs='?',type=Path,default=Path(__file__).resolve().parents[1]/'artifacts/chat-chain-audit/honglou-autonomy-2026-10-25/sources')
parser.add_argument('--include-reference-40',action='store_true',help='另行保存后40回，仅供隔离留存，不作为分析资料')
args=parser.parse_args()
out=args.output
out.mkdir(parents=True,exist_ok=True)
class Text(HTMLParser):
 def __init__(self): super().__init__(); self.depth=0; self.skip=0; self.parts=[]
 def handle_starttag(self,t,a):
  d=dict(a)
  if t=='div' and 'mw-parser-output' in d.get('class','').split() and not self.depth:self.depth=1;return
  if self.depth:
   if t=='div': self.depth+=1
   if t in ['script','style']:self.skip+=1
   if t in ['p','br','h1','h2','h3','li']:self.parts.append('\n')
 def handle_endtag(self,t):
  if self.depth:
   if t=='div':self.depth-=1
   if t in ['script','style']:self.skip=max(0,self.skip-1)
   if t in ['p','h1','h2','h3']:self.parts.append('\n')
 def handle_data(self,s):
  if self.depth and not self.skip:self.parts.append(s)
def get(n):
 url='https://zh.wikisource.org/zh-hans/'+urllib.parse.quote('紅樓夢/第%03d回'%n)
 file=out/('%03d.html'%n)
 if not file.exists():
  for attempt in range(4):
   try:
    data=urllib.request.urlopen(urllib.request.Request(url,headers={'User-Agent':'ManaNovelResearch/1.0 (public-domain literary QA)'}),timeout=65).read();file.write_bytes(data);break
   except Exception:
    if attempt==3:raise
    time.sleep(2*(attempt+1))
 data=file.read_bytes();p=Text();p.feed(re.sub(r'<sup[^>]*class="reference"[^>]*>.*?</sup>', '', data.decode(), flags=re.S));lines=[line.strip() for line in ''.join(p.parts).splitlines() if line.strip()]
 # Preserve body and chapter heading; exclude website navigation, notes and license.
 start=next(i for i,line in enumerate(lines) if re.match(r'^第[一二三四五六七八九十百零〇0-9]+回',line))
 lines=lines[start:]
 stop=next((i for i,line in enumerate(lines) if line in ['注释','注釋','注解','参考资料','註釋'] or line.startswith('↑') or '回目录' in line or line.startswith('此清朝作品')),len(lines))
 lines=lines[:stop];lines=[line for line in lines if line!='[编辑]' and line!='[編輯]']
 text='\n'.join(lines)+'\n'
 assert len(text)>1500,(n,len(text))
 (out/('%03d.txt'%n)).write_text(text)
 return {'chapter':n,'url':url,'htmlSha256':hashlib.sha256(data).hexdigest(),'textSha256':hashlib.sha256(text.encode()).hexdigest(),'characters':len(text),'retrievedAt':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime(file.stat().st_mtime))}
if __name__=='__main__':
 with concurrent.futures.ThreadPoolExecutor(max_workers=3) as ex:
  rows=[]
  for row in ex.map(get,range(1,121 if args.include_reference_40 else 81)):rows.append(row);print('downloaded',row['chapter'],row['characters'],flush=True);(out/'download-progress.json').write_text(json.dumps(rows,ensure_ascii=False,indent=2))
 for name,a,b in [('through-080.txt',1,81)]+([('full-120.txt',1,121),('reference-only-081-120.txt',81,121)] if args.include_reference_40 else []):
  (out/name).write_text('\n'.join((out/('%03d.txt'%n)).read_text() for n in range(a,b)))
 (out/('manifest.json' if args.include_reference_40 else 'manifest-080.json')).write_text(json.dumps({'source':'维基文库汇校本前80回，以庚辰本为底本；不含批语。具体版本依据索引快照核对，创作资料边界仅第一至第八十回。','chapters':rows,'count':len(rows),'extraction':'正文逐回从章节标题起，移除网页导航、注释列表、脚注链接编号与许可框；第一回来源所保留的回前文字原样保留，版本说明并非无编辑差异保证。',**({'futureReference':'reference-only-081-120.txt'} if args.include_reference_40 else {}),'creationBaseline':'through-080.txt'},ensure_ascii=False,indent=2))
