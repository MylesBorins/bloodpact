"""The bloodpact film score. 45.5 s, D minor, seven twelfths of a second to the beat, cut to picture.
Samples are CC0: VSCO 2 CE and VCSL. See README.md for where they go.

    uv run --with numpy --with scipy --with soundfile python score.py SAMPLES score.wav"""
import soundfile as sf, numpy as np, glob, os, re, sys
from scipy.signal import resample_poly, fftconvolve, butter, sosfilt, sosfiltfilt
from fractions import Fraction
R=sys.argv[1].rstrip("/")+"/vsco2/"; SR=48000; T=45.5; OFF=lambda t:0; RAW=False; n=int(SR*(T+6)); rng=np.random.default_rng(13)
N={'C':0,'C#':1,'D':2,'D#':3,'E':4,'F':5,'F#':6,'G':7,'G#':8,'A':9,'A#':10,'B':11}
bus={k:np.zeros((n,2)) for k in "sub voice braam syn bass lead tune spic strings low organ bells keys brass perc air fx dry scare hood".split()}
cache={}
def load(p):
    if p not in cache:
        x,sr=sf.read(p,always_2d=True); x=x[:,:2] if x.shape[1]>1 else np.repeat(x,2,1)
        f=Fraction(SR,sr); x=resample_poly(x,f.numerator,f.denominator,axis=0); e=np.abs(x).max(1); on=np.argmax(e>.02*e.max())
        cache[p]=x[max(0,on-240):]/(np.sqrt((x[on:on+SR]**2).mean())+1e-9)*.1
    return cache[p]
def bank(d,pat=r"_([A-G]#?)(\d)_",off=12,filt=""):
    o={}
    for p in sorted(glob.glob(R+glob.escape(d)+"/*.wav")):
        b=os.path.basename(p)
        if filt and not re.search(filt,b): continue
        g=re.search(pat,b)
        if g: o.setdefault(N[g[1]]+12*(int(g[2])+1)+off,[]).append(p)
    return o
def idx(pre,fn,filt=""):
    return {fn(int(re.search(r"(\d+)(?:_rr1)?\.wav",p)[1])):[p] for p in sorted(glob.glob(R+pre)) if re.search(filt,p)}
S="Strings/"; I=dict(
 vct=bank(S+"Cello Section/trem"),vcs=bank(S+"Cello Section/spic"),vc=bank(S+"Cello Section/susvib"),vcp=bank(S+"Cello Section/pizzT"),
 vlt=bank(S+"Violin Section/Trem"),vls=bank(S+"Violin Section/Spic"),vl=bank(S+"Violin Section/susVib"),vat=bank(S+"Viola Section/trem"),vas=bank(S+"Viola Section/spic"),
 cb=bank(S+"Solo Contrabass/SusNV",filt="v3"),cbt=bank(S+"Solo Contrabass/Trem"),sv=bank(S+"Solo Violin/Arco Vib",off=0,filt="_p"),
 tbn=bank("Brass/Tenor Trombone/sus",filt="v[23]"),tba=bank("Brass/Tuba/sus",filt="v2"),hn=bank("Brass/F Horn/sus",filt="v[23]"),
 harp=bank(S+"Harp",off=0),glk=bank("Percussion/Glock",r"_([A-G]#?)(\d)\.",12),
 org=idx("Keys/Organ/Loud/Rode_Man3Open_*.wav",lambda k:35+k),orq=idx("Keys/Organ/Quiet/NT5_Man3Quiet_*.wav",lambda k:k-86),ped=idx("Keys/Organ/Loud/Rode_Pedal_*.wav",lambda k:23+k),
 pno=idx("Keys/Upright Piano/Player_dyn1_rr1_*.wav",lambda k:21+2*k),pnf=idx("Keys/Upright Piano/Player_dyn3_rr1_*.wav",lambda k:21+2*k))
def warp(x,semi):
    """semi: number or per-sample curve in semitones."""
    if np.isscalar(semi): semi=np.full(int(len(x)/2**(semi/12)),semi)
    pos=np.cumsum(2**(semi/12)); pos=pos[pos<len(x)-2]; i=pos.astype(int); f=(pos-i)[:,None]
    return x[i]*(1-f)+x[i+1]*f
def put(b,x,t,db=0,pan=0,dur=None,a=.004,r=.08,env=None):
    t+=OFF(t)
    if dur: x=x[:int((dur+r)*SR)]
    x=x.copy(); L=len(x); na=min(int(a*SR),L); nr=min(int(r*SR),L)
    if na: x[:na]*=np.sin(np.linspace(0,np.pi/2,na))[:,None]**2
    if nr: x[-nr:]*=np.cos(np.linspace(0,np.pi/2,nr))[:,None]**2
    if env is not None: x*=np.interp(np.linspace(0,1,L),np.linspace(0,1,len(env)),env)[:,None]
    g=10**(db/20); th=(pan+1)*np.pi/4; x=x*g*np.array([np.cos(th),np.sin(th)])*1.414
    i=int(t*SR); 
    if i<0: x=x[-i:]; i=0
    e=min(len(bus[b]),i+len(x)); bus[b][i:e]+=x[:e-i]
def note(b,ins,m,t,dur=None,db=0,pan=0,a=.004,r=.12,env=None,bend=0,k=None):
    B=I[ins]; near=min(B,key=lambda q:abs(q-m)); c=B[near]; x=load(c[(k if k is not None else rng.integers(len(c)))%len(c)])
    s=m-near+bend if np.isscalar(bend) else m-near+np.interp(np.linspace(0,1,int(SR*(dur+r))),np.linspace(0,1,len(bend)),bend)
    put(b,warp(x,s),t,db,pan,dur,a,r,env)
def hit(b,p,t,db=0,pan=0,semi=0,dur=None,a=.001,r=.1,env=None,rev=False):
    x=load(R+p); x=warp(x,semi) if semi else x
    if dur: x=x[:int((dur+r)*SR)]
    if rev: x=x[::-1]
    put(b,x,t,db,pan,None,a,r,env)
P="VSCO 1 Percussion/"; M="Miscellania Raw/Misc 1/"; BT=.625
# ---- an old piano that will not hold its pitch
def box(m,t,db=-6,dur=3.5,wob=.14,oct=True):
    ph=rng.uniform(0,6); c=wob*np.sin(np.linspace(0,dur*4.2,60)+ph)+rng.normal(0,.05)-.18
    note("keys","pno",m,t,dur,db,-.18,r=.9,bend=c)
    if oct: note("keys","glk",m+12,t+.012,dur,db-13,.25,r=.9,bend=c*1.3)
DIES=[65,64,65,62,64,60,62,62]

O=sys.argv[1].rstrip("/")+"/orch/"
def bk(d,lo=0):
    o={}
    for p in sorted(glob.glob(O+d+"/*.wav")):
        g=re.search(r"_([A-G]#?)(\d)[_.]",os.path.basename(p))
        if g and N[g[1]]+12*(int(g[2])+1)+12>=lo: o.setdefault(N[g[1]]+12*(int(g[2])+1)+12,[]).append(p)
    return o
I.update(tpt=bk("tpt"),hns=bk("hns",36),tbs=bk("tbs",46),va=bank(S+"Viola Section/susvib"),bsn=bank("Woodwinds/Bassoon/vib"))
def bell(name,t,db=0,pan=0,semi=0,d=7): put("bells",warp(load(O+"bell/TB_hit_%s.wav"%name),semi),t,db,pan,d,a=.001,r=2.5)
def toll(t,db=0): bell("D4_v4_2",t,db,-.1,-12,9); bell("D4_v4_2",t+.006,db-7,.15); bell("A4_v4_1",t+.01,db-14,.3,-12)
def timp(m,t,db=0,v="v3"):   # timpani 2 and 3, retuned
    x=load(R+"Percussion/Timpani/Timpani3_Hit_%s_rr%d_Sum.wav"%(v,1+int(t*8)%2)); put("perc",warp(x,TM(m)),t,db,.2,None,a=.001,r=.3)
_x=load(R+"Percussion/Timpani/Timpani3_Hit_v3_rr1_Sum.wav")[int(.15*SR):int(.9*SR)].mean(1); _F=np.abs(np.fft.rfft(_x*np.hanning(len(_x)),2**19)); _f=np.fft.rfftfreq(2**19,1/SR); _b=(_f>60)&(_f<260)
TP=69+12*np.log2(_f[_b][_F[_b].argmax()]/440); print("timpani pitch",round(TP,2))
def TM(m): return -((TP-m)%12)
def drum(t,db=0): hit("perc",P+"drums/bass/bdrum_fff_1.wav",t,db,0,-2); hit("perc",P+"drums/bass/bdrum3_fff_1.wav",t+.006,db-4,0,-6)
def cym(t,db=0): hit("perc",P+"varMetal/Cymbals/susp/susp_hit_softmall_roll2_cresc.wav",t-2.0,db,-.25,-1,2.0,a=.5,r=.05)
def roll(m,t,d,db=0,env=(.15,.3,.6,1,1.7)):
    x=load(R+"Percussion/Timpani/Rolls/Timpani2_Roll_v5_rr1_Sum.wav"); put("perc",warp(x,-1),t,db,.2,d,a=.2,r=.04,env=list(env))
# Desks: each line is two passes, spread and a few cents apart, so a section sounds like a section.
def desk(b,ins,m,t,d,db,pan,a=.05,r=.22,env=None,wide=.25):
    for q in(0,1): note(b,ins,m,t+rng.uniform(0,.016),d,db-3,pan+(q-.5)*wide,a=a,r=r,env=env,bend=(q-.5)*.10,k=-1-q)
def strings(m,t,d,db=0,oct=True,env=None):
    desk("tune","vl",m,t,d,db,-.5,env=env)
    if oct: desk("tune","vl",m+12,t,d,db-4,-.62,env=env)
    desk("tune","va" if m-12>=48 else "vc",m-12,t,d,db-2,.2,env=env)
def lows(m,t,d,db=0,a=.03): desk("low","vc",m+12,t,d,db-2,.35,a=a); note("low","cb",m,t,d,db,.15,a=a,r=.2,k=-1); note("low","cb",m,t+.01,d,db-4,-.1,a=a,r=.2,bend=.05,k=0)
def horns(m,t,d,db=0,env=(1.15,1,.95)): desk("tune","hn",m,t,d,db,.45,a=.02,env=list(env)); desk("tune","tbn",m,t,d,db-3,-.3,a=.02,env=list(env))
def trumpets(m,t,d,db=0): desk("tune","tpt",m,t,d,db,-.1,a=.015,env=[1.1,1,.95])
def tutti(ch,t,d,db=0):
    for j,m in enumerate(ch): desk("brass","tbn" if m<62 else "hn",m,t,d,db-4,-.45+.3*j,a=.015,env=[1.4,1,.8,.6])
def organ(ch,bass,t,d,db=0,ins="org",a=.03,r=.25):
    for j,m in enumerate(ch): note("organ",ins,m,t+.006*j,d,db-3,-.4+.8*j/max(1,len(ch)-1),a=a,r=r)
    note("organ","ped",bass,t,d,db,0,a=a,r=r)
def spic(ch,t0,t1,db0,db1,ins,pan,step=BT/4,acc=4):
    k=0; t=t0
    while t<t1-.02:
        u=(t-t0)/(t1-t0); note("spic",ins,ch[k%len(ch)],t+rng.normal(0,.005),.35,db0+(db1-db0)*u+(4 if k%acc==0 else 0)+rng.normal(0,.7),pan,a=.001,r=.1); k+=1; t+=step
def arp(ch): a,b,c=ch[:3]; return [a,c,b,c,a+12,c,b,c]

WHICH='D'
SX=BT/4
# ================================================================ A: one organist, one huge church
def og(m,t,d,db=-6,pan=0,ins="org",a=.006,r=.07): note("organ",ins,m,t,d,db,pan,a=a,r=r)
def pedal(m,t,d,db=-3): note("organ","ped",m,t,d,db,0,a=.01,r=.12); note("organ","ped",m+12,t,d,db-5,0,a=.01,r=.12)
def full(ch,bass,t,d,db=0,r=.12):
    for j,m in enumerate(ch): og(m,t,d,db-5,-.5+j/max(1,len(ch)-1),r=r)
    pedal(bass,t,d,db)
def run(ms,t,db0,db1,ins="org",pan=0,step=SX,leg=1.04):
    for k,m in enumerate(ms): og(m,t+k*step,step*leg,db0+(db1-db0)*k/len(ms),pan,ins,r=.05)
def organ_score():
    toll(.35,-2); pedal(26,1.0,6.1,-16)
    for m,t,d in [(65,2.5,.6),(64,3.125,.6),(65,3.75,.6),(62,4.375,.6)]: og(m,t,d,-13,-.2,"orq",a=.03); og(m-12,t,d,-15,.2,"orq",a=.03)
    # a diminished seventh built from the floor, key by key. Then breath. Then home.
    for k,m in enumerate([37,40,43,46,49,52,55,58,61,64,67,70,73]): og(m,5.0+k*.125,2.13-k*.125,-15+.75*k,-.5+k/12,r=.03)
    note("organ","ped",26,5.0,2.13,-8,0,a=.3,r=.03)
    full([50,57,62,65,69,74],26,7.5,1.22,3)
    for t,c,b,d in [(8.75,[50,58,62,65],34,.61),(9.375,[50,55,58,62],31,.61),(10.0,[52,57,60,64],33,.61),(10.625,[48,55,57,60],29,.61),(11.25,[50,57,62],26,1.1)]: full(c+[c[-1]+12],b,t,d,0)
    # one hand alone
    A=[74,69,65,69,74,69,65,69, 74,70,65,70,74,70,65,70, 74,70,67,70,74,70,67,70, 73,69,64,69,73,76,73,69]
    run(A,12.5,-11,-7,"orq",-.3)
    for m,t,d in [(50,12.5,1.2),(46,13.75,1.2),(43,15.0,1.2),(45,16.25,1.2)]: og(m,t,d,-13,.3,"orq")
    # both hands, and the feet take the tune
    B=[74,77,74,69,65,69,74,77, 74,77,74,70,65,70,74,77]
    run(B,17.5,-6,-4,"org",-.35); run([m-12 for m in B[4:]+B[:4]],17.5,-9,-7,"org",.35)
    for m,t in [(41,17.5),(40,18.125),(41,18.75),(38,19.375)]: pedal(m,t,.6,-2)
    full([49,55,58,64,70,73],28,20.0,.55,2); full([49,55,58,64,70,73],28,20.625,.28,-1)
    run([76,73,70,67,64,61,58,55,57,61,64,69],20.94,-5,-3,"org",0,.125); pedal(33,21.25,1.2,-3)
    # a chorale from the far end
    for t,c,b,d in [(22.5,[53,57,62,65],38,.62),(23.125,[52,55,61,64],33,.62),(23.75,[53,58,62,65],34,.62),(24.375,[50,57,62],38,1.0),(25.4,[53,58,62,70],34,.84),(26.25,[52,57,61,69],33,.6),(26.875,[55,57,61,67],33,.58)]:
        for j,m in enumerate(c): og(m,t,d,-9,-.3+.2*j,"orq",a=.05,r=.2)
        note("organ","ped",b,t,d,-11,0,a=.06,r=.2)
    bell("D5_v4_1",25.4,-6,.1)
    # toccata
    C=[(27.5,62,65,69),(28.75,62,65,70),(30.0,60,64,69),(31.25,62,67,70)]
    for t,a,b,c in C:
        run([a+12,c,b,c,a+12,c,b+12,c]+[a+12,c+12,b+12,c+12][:0],t,-3,-3,"org",-.4)
        run([a,b,c,b,a,b,c,b],t,-6,-6,"org",.4)
    for m,t,d in [(41,27.5,.6),(40,28.125,.6),(41,28.75,.6),(38,29.375,.6),(40,30.0,.6),(36,30.625,.6),(38,31.25,1.2)]: pedal(m,t,d,1)
    for t,c in [(27.5,[50,57]),(28.75,[50,58]),(30.0,[52,57]),(31.25,[50,55])]:
        for m in c: og(m,t,1.2,-8)
    D=[74,77,81,77,74,77,81,77,75,79,82,79,75,79,82,79]; run(D,32.5,-2,-1,"org",-.4); run([m-12 for m in D],32.5,-5,-4,"org",.4)
    pedal(34,32.5,.61,2); pedal(31,33.125,.61,2)
    for m in (58,62,65): og(m,32.5,.61,-7)
    for m in (55,58,62): og(m,33.125,.61,-7)
    full([49,55,57,64,69,73,76,79],33,33.75,1.02,2,r=.04)
    for t,b,g in [(29.58,"D5_v4_1",-1),(30.05,"A4_v4_1",0),(30.52,"D4_v4_2",1)]: bell(b,t,g)
    full([50,57,62,65,69,74,77,81],26,35.0,2.35,4,r=.5); toll(35.0,1)
    for m in (50,57,62,65): og(m,37.4,3.6,-15,(m-57)/20,"orq",a=.6,r=.5)
    note("organ","ped",26,37.4,3.6,-14,0,a=.6,r=.5); toll(39.4,-4)
# ================================================================ B: midnight picture, 1981
def tone(m,d,cut,db=0,pan=0,t=0,b="syn",kind="saw",a=.004,r=.05,det=(-.07,0,.07),res=0.0,glidefrom=None,vib=0):
    L=int((d+r)*SR); q=np.arange(L)/SR; env=np.ones(L); na=max(1,int(a*SR)); env[:na]=np.linspace(0,1,na); nr=int(r*SR); env[-nr:]*=np.linspace(1,0,nr)**2
    fc=np.interp(q,np.linspace(0,d+r,len(cut)),cut); out=np.zeros((L,2))
    for z,dt in enumerate(det):
        mm=m+dt+vib*np.sin(2*np.pi*5.2*q)*np.clip(q*2-.4,0,1)
        if glidefrom is not None: mm=mm+(glidefrom-m)*np.exp(-q/.045)
        f=440*2**((mm-69)/12); ph=2*np.pi*(np.cumsum(f)/SR+rng.uniform()); y=np.zeros(L); f0=f.mean()
        for k in range(1,int(min(60,min(max(cut)*3.5,15000)/f0))+1):
            if kind=="sq" and k%2==0: continue
            w=k*f/fc; g=1/np.sqrt(1+w**8)*(1+res*np.exp(-((w-1)/.16)**2)); y+=np.sin(k*ph)*g/k
        p=0 if len(det)==1 else (z/(len(det)-1)-.5)*1.1; out+=y[:,None]*np.array([np.sqrt(.5-p/2),np.sqrt(.5+p/2)])
    put(b,out*env[:,None]/len(det)**.5*.22,t,db,pan,None,a=0,r=0)
def kick(t,db=0):
    q=np.arange(int(.5*SR))/SR; x=np.sin(2*np.pi*(46*q+ (150-46)*.030*(1-np.exp(-q/.030))))*np.exp(-q/.16)+.25*np.exp(-q/.004)*rng.normal(size=len(q)); put("perc",np.repeat(x[:,None],2,1)*.42,t,db,a=0,r=.05)
def snare(t,db=0):   # gated plate
    q=np.arange(int(.42*SR))/SR; nz=sosfilt(butter(2,[900,8500],"band",fs=SR,output="sos"),rng.normal(size=(len(q),2)),axis=0); g=np.where(q<.24,.55,.55*np.exp(-(q-.24)/.018)); bd=np.sin(2*np.pi*(178*q))*np.exp(-q/.07)
    put("dry",(nz*(g*.35+np.exp(-q/.02)*.6)[:,None]+bd[:,None]*.6)*.30,t,db-9,a=0,r=.02)
def hat(t,db=0): q=np.arange(int(.05*SR))/SR; put("dry",sosfilt(butter(2,7500,"high",fs=SR,output="sos"),rng.normal(size=(len(q),2)),axis=0)*np.exp(-q/.013)[:,None]*.12,t,db-9,.25,a=0,r=.01)
def boom(t,db=0): q=np.arange(int(2.6*SR))/SR; x=np.sin(2*np.pi*(33*q+40*.09*(1-np.exp(-q/.09))))*np.exp(-q/.8); put("perc",np.repeat(x[:,None],2,1)*.5,t,db,a=.001,r=.2)
def pads(ch,t,d,cut,db=-10,a=.5,r=.5):
    for j,m in enumerate(ch): tone(m,d,cut,db,-.5+j/max(1,len(ch)-1),t,"syn",a=a,r=r,det=(-.10,-.03,.05,.11))
def seq(ch,t0,t1,c0,c1,db,b="bass"):
    k=0; t=t0
    while t<t1-.02:
        c=c0+(c1-c0)*(t-t0)/(t1-t0); m=ch[k%len(ch)]; tone(m,SX*.62,[c*1.8,c*.8,c*.4],db+(2 if k%4==0 else 0),0,t,b,a=.002,r=.03,det=(-.05,.05),res=1.4); k+=1; t+=SX
def ld(m,t,d,db=0,g=None): tone(m,d,[900,3200,2400],db,-.12,t,"lead",a=.012,r=.14,det=(-.06,.06),glidefrom=g,vib=.14); tone(m-12,d,[700,1500,1100],db-5,.15,t,"lead","sq",a=.012,r=.14,det=(0,))
def glass(m,t,db=0,pan=0): 
    q=np.arange(int(2.2*SR))/SR; f=440*2**((m-69)/12); x=np.sin(2*np.pi*f*q+2.2*np.exp(-q/.25)*np.sin(2*np.pi*f*3.5*q))*np.exp(-q/.7); put("keys",np.repeat(x[:,None],2,1)*.16,t,db,pan,a=.001,r=.2)
def synth_score():
    tone(26,7.0,[90,140,200,420,900],-4,0,.05,"bass",a=1.5,r=.06,det=(-.06,.06))
    boom(.47,-3); boom(2.5,-2)
    for m,t in zip([77,76,77,74],[2.5,3.125,3.75,4.375]): glass(m,t,-3,-.2); glass(m-12,t,-7,.2)
    seq([38,38,50,38,38,41,38,37],5.0,7.1,180,2200,-5)
    pads([50,57,58],5.0,2.1,[300,700,2600],-10,a=1.2,r=.03)
    boom(7.5,5); snare(7.5,2); pads([50,57,62,65],7.5,1.2,[4200,1500,900],-5,a=.004,r=.2); tone(26,1.2,[1800,500,240],3,0,7.5,"bass",a=.003,r=.1)
    BA={26:[38,38,50,38,38,41,38,37],34:[34,34,46,34,34,38,34,41],33:[33,33,45,33,33,40,33,37],31:[31,31,43,31,31,38,31,34]}
    for t,b in [(8.75,34),(10.0,33),(11.25,26)]: seq(BA[b],t,t+1.25,600,500,-2)
    for t,c in [(8.75,[50,58,65]),(10.0,[52,57,64]),(11.25,[50,57,62])]: pads(c,t,1.2,[900,1300],-11,a=.08,r=.2)
    prev=None
    for m,t,d in [(65,8.75,.6),(62,9.375,.6),(64,10.0,.6),(60,10.625,.6),(62,11.25,1.1)]: ld(m,t,d,-3,prev); prev=m
    for t in np.arange(8.75,12.4,BT): kick(t,-4)
    # code: just the machine
    for t,b in [(12.5,26),(13.75,34),(15.0,31),(16.25,33)]: seq(BA[b],t,t+1.25,350+90*(t-12.5),450+90*(t-12.5),-3)
    for t in np.arange(12.5,17.4,BT): kick(t,-5)
    for k in range(32): (hat(12.5+k*SX,-3-(k%2)*4) if k>7 else None)
    for m,t in [(74,15.6),(77,15.76),(81,15.91),(86,16.07)]: glass(m,t,-4,.3)
    # bound
    for t,b in [(17.5,26),(18.75,34),(20.0,27),(21.25,33)]: seq(BA.get(b,[27,27,39,27,27,34,27,33]),t,t+1.25,900,1300,-1)
    for t,c in [(17.5,[50,57,62]),(18.75,[50,58,62]),(20.0,[51,58,63]),(21.25,[49,57,61])]: pads(c,t,1.2,[1200,1800],-9,a=.05,r=.15)
    for k,t in enumerate(np.arange(17.5,22.4,BT)): kick(t,-2); (snare(t,0) if k%2 else None)
    for k in range(32): hat(17.5+k*SX,-2-(k%2)*4)
    boom(20.0,2); prev=None
    for m,t,d in [(65,17.5,.6),(64,18.125,.6),(65,18.75,.6),(62,19.375,.6),(63,20.0,1.2),(61,21.25,1.1)]: ld(m,t,d,-2,prev); prev=m
    # vigil
    pads([50,57,62,65],22.5,2.6,[500,900,600],-7,a=.4,r=.6); pads([46,53,58,62],25.0,1.4,[600,900],-8,a=.3,r=.3); pads([45,52,57,61],26.25,1.2,[700,3000],-8,a=.2,r=.05)
    tone(26,2.5,[160,260,160],-1,0,22.5,"bass",a=.2,r=.2,det=(-.05,.05)); tone(34,1.25,[180,260],-1,0,25.0,"bass",a=.1,r=.1,det=(-.05,.05)); tone(33,1.2,[200,900],-1,0,26.25,"bass",a=.05,r=.04,det=(-.05,.05))
    for m,t in [(77,22.5),(76,23.125),(77,23.75),(74,24.375),(86,25.4),(81,25.56),(77,25.71)]: glass(m,t,-1,-.2)
    boom(25.4,0)
    for k in range(4): snare(26.875+k*SX,-8+2*k)
    # full
    for t,b,d in [(27.5,26,1.25),(28.75,34,1.25),(30.0,33,1.25),(31.25,31,1.25),(32.5,34,.625),(33.125,31,.625),(33.75,33,1.2)]: seq(BA[b],t,t+d,1400,2400,1)
    for t,c,d in [(27.5,[50,57,62,65],1.2),(28.75,[50,58,62,65],1.2),(30.0,[52,57,60,64],1.2),(31.25,[50,55,58,62],1.2),(32.5,[50,58,62,65],.6),(33.125,[50,55,58,62],.6),(33.75,[49,57,61,64],1.2)]: pads(c,t,d,[2200,3000],-6,a=.02,r=.12)
    for k,t in enumerate(np.arange(27.5,34.9,BT)): kick(t,0); (snare(t,2) if k%2 else None)
    for k in range(48): hat(27.5+k*SX,-(k%2)*4)
    for k in range(8): snare(34.375+k*SX/2,-6+k)
    prev=None
    for m,t,d in [(77,27.5,.6),(76,28.125,.6),(77,28.75,.6),(74,29.375,.6),(76,30.0,.6),(72,30.625,.6),(74,31.25,1.2),(77,32.5,.6),(79,33.125,.6),(81,33.75,1.2)]: ld(m,t,d,1,prev); prev=m
    for m,t,p in [(86,29.58,0),(81,30.05,-.5),(89,30.52,.5)]: glass(m,t,3,p); glass(m-12,t,0,p)
    boom(35.0,7); snare(35.0,3); pads([50,57,62,65,74],35.0,4.6,[5200,2200,1100,600,280],-2,a=.004,r=1.4); tone(26,5.0,[2400,700,300,160,90],4,0,35.0,"bass",a=.003,r=1.2,det=(-.06,.06))
    for m,t in [(77,37.5),(76,38.3),(77,39.1),(74,39.9)]: glass(m,t,1,-.1); glass(m-12,t,-3,.2)
# ================================================================ C: drums in a stone room
def big(t,db=0,p=0): hit("perc",P+"drums/bass/bdrum_fff_1.wav",t+rng.uniform(0,.006),db,p,-3); hit("perc",P+"drums/bass/bdrum3_fff_1.wav",t+rng.uniform(0,.010),db-3,-p,-7); hit("perc",P+"drums/bass/bdrum_f_1.wav",t+rng.uniform(.002,.012),db-5,p*.5,4)
def small(t,db=0,p=0): hit("perc",P+"drums/bass/bdrum_mp_1.wav",t+rng.uniform(0,.006),db,p,5,.35,r=.1)
def chain(t,db=0,p=0): 
    for j in range(3): hit("perc",M+"metal_hit%d.wav"%rng.integers(1,9),t+j*.018,db-3*j,p,-5-j)
def groove(t0,t1,db,dense):
    pat=[(0,3,1),(3,1,0),(4,0,0),(6,2,1),(8,2.5,1),(11,1,0),(12,0,0),(14,1.5,1),(15,1,0)]
    t=t0
    while t<t1-.05:
        for st,g,bg in pat:
            u=t+st*SX
            if u>=t1-.02: break
            if bg: big(u,db+g-3,.15)
            elif dense>0: small(u,db+g-1,-.4)
        if dense>1:
            for st in range(16):
                if t+st*SX<t1-.02 and st%4!=0: small(t+st*SX,db-7+rng.normal(0,1.2),.45)
        t+=2.5
def drone(t,d,db,m=26,env=(.6,1,.9)):
    note("low","cb",m+12,t,d,db,.2,a=.25,r=.3,env=list(env),k=-1); note("low","cb",m+12,t,d,db-2,-.2,a=.35,r=.3,env=list(env),bend=.13,k=0); note("organ","ped",m,t,d,db-6,0,a=.4,r=.3,env=list(env)); note("low","vc",m+19,t,d,db-7,.4,a=.4,r=.3,env=list(env),k=-1)
def vc(m,t,d,db=-1): note("tune","vc",m,t,d,db,-.1,a=.09,r=.3,k=-1,bend=[-.35,0,0,.05,0]); note("tune","cb",m-12,t,d,db-5,.1,a=.09,r=.3,k=-1)
def ritual_score():
    toll(.35,-3); drone(.3,6.8,-10,env=(.2,.6,.8,1.3))
    for t in (2.5,3.75,5.0,5.625,6.25): big(t,-9+.9*(t-2.5))
    for k in range(5): small(6.41+k*.14,-10+1.4*k,.3)
    big(7.5,7); chain(7.5,-6); hit("perc",P+"varMetal/Gong/gong_hit_ff.wav",7.5,-3,.1,-5,6,r=2.5); drone(7.5,4.95,-2,env=(1.3,1,.9)); toll(7.5,-2)
    for m,t,d in [(53,8.75,.62),(52,9.375,.62),(53,10.0,.62),(50,10.625,1.7)]: vc(m,t,d)
    big(10.0,0); big(11.25,-1)
    groove(12.5,17.5,-4,1); drone(12.5,4.95,-6)
    groove(17.5,22.4,-1,2); drone(17.5,2.45,-3); drone(20.0,2.4,-2,27)
    for m,t,d in [(53,17.5,.62),(52,18.125,.62),(53,18.75,.62),(50,19.375,.6),(51,20.0,2.2)]: vc(m,t,d,1)
    big(20.0,5); chain(20.0,-4,.2)
    drone(22.5,2.9,-7); drone(25.4,2.05,-6,env=(.6,.9,1.8))
    for m,t,d in [(57,22.6,1.1),(55,23.75,.55),(53,24.3,1.05)]: vc(m,t,d,-2)
    big(25.4,2); bell("D5_v4_1",25.4,-7); bell("D5_v4_1",25.42,-13,.4,.4)
    for k in range(8): small(26.25+k*SX,-11+1.5*k,-.3+.1*k)
    groove(27.5,34.9,2,2); drone(27.5,3.7,0); drone(31.25,3.7,1,env=(1,1,1.4))
    for t in np.arange(27.5,34.9,1.25): chain(t+.625,-9,.35)
    for m,t,d in [(65,27.5,.62),(64,28.125,.62),(65,28.75,.62),(62,29.375,.62),(64,30.0,.62),(60,30.625,.62),(62,31.25,1.25),(65,32.5,.62),(64,33.125,.62),(65,33.75,1.2)]: vc(m-12,t,d,4); desk("brass","tbn",m-12,t,d,-3,-.3,a=.03); desk("brass","hn",m-12,t,d,-3,.4,a=.03)
    for t,b,g in [(29.58,"D5_v4_1",0),(30.05,"A4_v4_1",1),(30.52,"D4_v4_2",2)]: bell(b,t,g)
    for k in range(8): big(34.375+k*SX/2,-8+1.2*k)
    big(35.0,9); chain(35.0,-3); hit("perc",P+"varMetal/Gong/gong_hit_ff.wav",35.0,1,.1,-6,6,r=2.5); toll(35.0,1); drone(35.0,6.0,0,env=(1.4,1,.7,.4,.2))
    for m,t,d in [(53,37.5,.8),(52,38.3,.8),(53,39.1,.8),(50,39.9,1.3)]: vc(m,t,d,-3)
def noise(d,lo,hi,env): x=rng.normal(size=(int(d*SR),2)); x=sosfilt(butter(2,[lo,hi],"band",fs=SR,output="sos"),x,axis=0); return x/np.sqrt((x**2).mean())*.1*np.interp(np.linspace(0,1,len(x)),np.linspace(0,1,len(env)),env)[:,None]
def keys(t0,k,ms=.046):
    for i in range(k): put("dry",noise(.022,1400,6500,[1.5,.5,.2,0]),t0+(i+1)*ms+rng.normal(0,.004),-20+rng.normal(0,2),-.1+rng.normal(0,.05)); put("dry",noise(.03,180,600,[1,.4,0]),t0+(i+1)*ms+.003,-21,-.1)

ST=.125   # a sixteenth at 120
def sub(t,db=0,f0=95,f1=36,dec=.55):
    q=np.arange(int(1.8*SR))/SR; x=np.sin(2*np.pi*(f1*q+(f0-f1)*.045*(1-np.exp(-q/.045))))*np.exp(-q/dec); put("sub",np.repeat(x[:,None],2,1)*.5,t,db,a=.001,r=.2)
def crowd(t,db=0,k=5,low=True):
    """Many players on one beat: same stroke, different drums, never quite together."""
    F=["bdrum_fff_1","bdrum3_fff_1","bdrum_f_1"]
    for j in range(k): hit("perc",P+"drums/bass/%s.wav"%F[j%3],t+(0 if j==0 else abs(rng.normal(0,.009))),db-2-.9*j,(-1)**j*.17*j,[-2,-6,3,6,-4,8,1][j%7]+rng.uniform(-.4,.4))
    put("perc",noise(.018,1500,7000,[2.5,.8,0]),t,db-13)
    if low: sub(t,db-3)
def tom(t,db=0,p=0,s=7): hit("perc",P+"drums/bass/bdrum_f_1.wav",t+rng.normal(0,.003),db,p,s+rng.uniform(-.3,.3),.30,r=.12); put("perc",noise(.012,1800,6000,[2,.5,0]),t,db-15,p)
def rim(t,db=0,p=.5): put("dry",noise(.030,1700,5200,[3,.7,.2,0]),t+rng.normal(0,.002),db-14,p); hit("perc",P+"drums/bass/bdrum_mp_1.wav",t,db-8,p,12,.10,r=.05)
def iron(t,db=0,p=.2):
    for j in range(4): hit("perc",M+"metal_hit%d.wav"%[1,4,7,2][j],t+j*.006,db-2*j,p*(-1)**j,-9+2*j)
def grid(t0,bars,pat,fn,db,**k):
    for b in range(bars):
        for i,c in enumerate(pat):
            if c!=".": fn(t0+b*2+i*ST,db+{"X":3,"x":0,"o":-5,"-":-10}[c]+rng.normal(0,.5),**k)
# a voice: glottal pulses through three moving throat resonances, sung by a crowd of slightly different men
def men(m,t,d,db=0,vow=("o","a"),k=9,a=.06,r=.25):
    V={"o":(430,780,2450),"a":(680,1080,2550),"u":(320,660,2300),"e":(480,1650,2500)}
    L=int((d+r)*SR); q=np.arange(L)/SR; out=np.zeros((L,2)); mv=np.clip(q/max(d,.01),0,1)
    for z in range(k):
        f=440*2**((m-69+rng.normal(0,.09)+.10*np.sin(2*np.pi*rng.uniform(4.2,5.4)*q+rng.uniform(0,6))-.9*np.exp(-q/.05))/12); ph=2*np.pi*(np.cumsum(f)/SR+rng.uniform()); y=np.zeros(L); sz=rng.uniform(.94,1.07); f0=f.mean()
        F=[sz*(V[vow[0]][i]*(1-mv)+V[vow[1]][i]*mv) for i in range(3)]
        for h in range(1,int(3600/f0)):
            w=h*f; g=sum(A/(1+((w-F[i])/B)**2) for i,(A,B) in enumerate([(1,75),(.55,95),(.20,150)])); y+=np.sin(h*ph)*g/h**.75
        p=rng.uniform(-.7,.7); o=int(abs(rng.normal(0,.018))*SR); y=np.roll(y,o); y[:o]=0; out+=y[:,None]*np.array([np.sqrt(.5-p/2),np.sqrt(.5+p/2)])
    e=np.minimum(1,q/a)*np.where(q<d,1,np.clip(1-(q-d)/r,0,1)**2); put("voice",out*e[:,None]/k**.5*.17,t,db,a=0,r=0)
def braam(t,d,db=0,m=26):
    tone(m,d,[300,2600,1100,500],db,0,t,"braam",a=.02,r=.5,det=(-.12,-.05,.04,.13)); tone(m+12,d,[400,3000,1200,500],db-4,.1,t,"braam",a=.02,r=.5,det=(-.1,.09))
    for x,g in((m+12,0),(m+24,-3),(m+19,-5)): desk("braam","tbn",x,t,min(d,2.6),db-6+g,-.2,a=.03,r=.5,env=[.8,1.3,.8,.5])
def rise(t,d,db=0):
    L=int(d*SR); q=np.linspace(0,1,L); x=rng.normal(size=(L,2)); lo=sosfilt(butter(2,[200,900],"band",fs=SR,output="sos"),x,axis=0); hi=sosfilt(butter(2,[1500,8000],"band",fs=SR,output="sos"),x,axis=0); put("fx",(lo*(1-q)[:,None]+hi*q[:,None])*(q**2.6)[:,None]*.35,t,db,a=0,r=.005)
def half(t,a,n=8):
    for pat,fn,db,k in (("X..x..X...x.X...",crowd,-3,dict(k=5)),("..o..o.xo..x.oxx",tom,-4,dict(p=-.45)),("o.xo.xo.xo.xo.xo",tom,-9,dict(p=.45,s=11)),("x-o-x-o-x-o-x-o-",rim,-3,{})):
        for i,c in enumerate(pat[:n]):
            if c!=".": fn(t+i*ST,db+a+{"X":3,"x":0,"o":-5,"-":-10}[c],**k)

# ==== One piece. 16 bars, 14 frames to the beat. One pulse, one tune (F E F D), one line from the match to the name.
B=7/12; BAR=4*B; SX=ST=B/4
bar=lambda n,b=1,s=0:(n-1)*BAR+(b-1)*B+s*ST       # bar and beat count from 1
P1=[53,52,53,50]; P2=[52,48,50,45]
OFF=lambda t: BAR if t>=bar(8)-.02 else 0
def row(n,pat,fn,db,**k):
    for i,c in enumerate(pat):
        if c!=".": fn(bar(n,1,i),db+{"X":3,"x":0,"o":-5,"-":-10}[c]+rng.normal(0,.4),**k)
def deep(t,db): crowd(t,db,3,db>-9)
def full5(t,db): crowd(t,db,5)
# -- the floor: one low tone whose throat opens for the whole film
GLOW=lambda t:float(np.interp(t,[0,7,9.33,14,18.67,25.6,28],[75,130,300,260,520,900,2600]))
def floor(m,t,d,db): tone(m,d,[GLOW(t+d*u) for u in np.linspace(0,1,9)],db,0,t,"braam",a=.12,r=.14,det=(-.07,-.02,.03,.08)); tone(m+12,d,[GLOW(t+d*u)*1.2 for u in np.linspace(0,1,9)],db-7,.1,t,"braam",a=.12,r=.14,det=(-.05,.06))
floor(26,0,bar(4,2),-11); floor(26,bar(5),bar(8,3)-bar(5),-9); floor(33,bar(8,3),2*B+.25,-7); floor(26,bar(9)-.06,BAR+.1,-5)
CH=[(10,1,26),(10,3,33),(11,1,34),(11,3,31)]
for n,b,m in CH: floor(m,bar(n,b),2*B,-5)
floor(33,bar(12),BAR,-4)
for n,d,g in((1,BAR*2.1,-15),(3,BAR*1.25,-12),(5,BAR*2.1,-7),(7,BAR*2.2,-6),(9,BAR*2.1,-5),(11,BAR*2,-4)): drone(bar(n),d,g,env=(.8,1,1))
# -- the pulse: dum-dum on one and its answer on three. It never stops until she does.
for n,g in((1,-11),(2,-9),(3,-7)): row(n,"X..x....",deep,g)
row(2,"........o..-....",deep,-8); row(3,"........x..o....",deep,-7); row(4,"X...",deep,-5)
for n,g in((5,-6),(6,-4),(7,-4),(8,-3)): row(n,"X..x....x.....x." if n>5 else "...x....x.....x.",full5,g)
row(6,"..o..o....o..o..",tom,-6,p=-.4)
for n in(7,8): row(n,"..o..oo...o..oxo",tom,-5,p=-.4); row(n,"o.-.o.-.o.-.o.-.",rim,-3)
for n in(5,6,7): iron(bar(n,3),-13)
row(8,"..............xx",tom,-1,p=.3); 
for n,g in((9,-1),(10,0),(11,0)):
    row(n,"X..x....X.....x.",full5,g); row(n,"..x..xo...x..oxx",tom,-2+g,p=-.45); row(n,"o.xo.xo.o.xo.xo.",tom,-7+g,p=.45,s=11); row(n,"x-o-x-o-x-o-x-o-",rim,-1); iron(bar(n,3),-6)
row(12,"X..xX..xX.x.XxXx",full5,1); row(12,"xoxxxoxxxxxxxxxx",tom,-1,p=-.45); row(12,"oxoxoxoxxxxxxxxx",tom,-4,p=.45,s=12); row(12,"X.x.X.x.XxXxXxXx",rim,0)
# -- 1 to 4. a match, one voice, and a drop let go into silence
men(38,.3,bar(4,2)-.3,-17,("u","o"),7,a=1.6,r=.12)
for k,m in enumerate(P1): men(m,bar(2)+2*k*B,2*B*.94,-10+1.2*k,("u","o"),7,a=.12,r=.3)
rise(bar(4,2),7*B/4+B*1.25,-7)
# -- 5. it lands
t=bar(5); crowd(t,8,7); sub(t,5,120,31,1.0); iron(t,-5); toll(t,-1); braam(t,2.3,1); men(38,t,1.9,-3,("a","o"),11,a=.02); hit("perc",P+"varMetal/Gong/gong_hit_ff.wav",t,-6,.1,-5,5,r=2); put("fx",noise(.10,300,2600,[2,.6,0]),t,0)
# -- 5 to 8. the tune in the low strings, then its answer
for k,m in enumerate(P1): t=bar(5)+2*k*B; vc(m,t,2*B*.95,-1+(k>0)); note("tune","va",m+12,t,2*B*.95,-9,.3,a=.12,r=.3,k=-1)
for k,m in enumerate(P2): t=bar(7)+2*k*B; vc(m,t,2*B*.95,1); note("tune","va",m+12,t,2*B*.95,-6,.3,a=.10,r=.3,k=-1); men(m,t,2*B*.9,-7,("o","a"),9,a=.05)
bell("D5_v4_1",bar(8),-5,.2)
rise(bar(8),4*B,-6)
for m,g in((45,-3),(57,-6)): horns(m,bar(8,3),2*B+.05,g,env=(.25,.6,1.2))
men(45,bar(8,3),2*B+.05,-3,("u","a"),11,a=.5,r=.3)
for j,m in enumerate((57,61,64,69)): note("strings","vlt",m,bar(8),4*B+.1,-9,-.5+.33*j,a=1.2,r=.3,env=[.2,.5,1,1.5],k=1)
for i in range(8): tom(bar(8,3)+i*ST,-7+1.0*i,-.4+.1*i); 
for i in (4,6,7): crowd(bar(8,3)+i*ST,-4+.5*i,4)
# -- 9 to 11. everyone. The tune belongs to the platforms: one note each, and the last for the ring.
t=bar(9); crowd(t,5,6); sub(t,1); braam(t,2.2,-1); men(38,t,1.9,1,("a","o"),13,a=.02); men(50,t,1.9,-4,("a","o"),9,a=.02); timp(38,t,-2)
vc(50,bar(9),4*B,2); note("tune","va",62,bar(9),4*B,-4,.3,a=.05,r=.3,k=-1); desk("tune","vl",69,bar(9),4*B,-7,-.4,a=.08,r=.3)
horns(50,bar(9),2*B,-4); horns(50,bar(9,3),1.15,-3); horns(52,bar(9,4),.58,-2)
for j,c in enumerate((50,57,62)): note("strings","vlt",c+12,bar(9),4*B,-10,-.5+.4*j,a=.05,r=.25,k=1)
V=[(50,57,62),(52,57,61),(53,58,62),(50,55,58)]
for k,(n,b,m) in enumerate(CH):
    t=bar(n,b); q=P1[k]; crowd(t,5,6); braam(t,1.05,-1,m); timp(38 if m==26 else m+12 if m>31 else 43,t,-3)
    men(q,t,1.05,4,("o","a"),13,a=.015,r=.15); men(q+12,t,1.05,0,("a","a"),9,a=.015,r=.15)
    horns(q+12,t,1.08,1); trumpets(q+24 if q<53 else q+12,t,1.08,-4); vc(q,t,1.08,1)
    for j,c in enumerate(V[k]): note("strings","vlt",c+12,t,1.08,-9,-.5+.3*j,a=.05,r=.12,k=1)
    bell(["A4_v4_1","D5_v4_1","A4_v4_1","D4_v4_2"][k],t,2,.2)
# -- 12. the dominant, climbing, four steps short of home
for k,m in enumerate([45,46,47,49]):
    t=bar(12,1+k); braam(t,.55,0+k*.7,33); men(m,t,.53,4+.5*k,("o","a"),13,a=.01,r=.05); men(m+12,t,.53,1+.7*k,("a","a"),9,a=.01,r=.05); horns(m+12,t,.54,1+.5*k); trumpets(m+12,t,.54,-3+k); vc(m+12,t,.54,1); iron(t,-6,.4)
for j,m in enumerate([57,61,64,69,73,76]): note("strings","vlt",m,bar(12),BAR,-6,-.6+.24*j,a=.3,r=.01,env=[.3,.6,1,2],k=1)
rise(bar(12),BAR,2); roll(45,bar(12),BAR,-2)
# -- 13. a music box has the first three notes. The room has the last one.
END=bar(13); NAME=END+8*B
put("hood",noise(8*B-.02,40,170,[.5,1,1,1,1,.9]),END+.01,-27)
for k,m in enumerate((77,76,77)):
    t=END+(1+2*k)*B; note("hood","glk",m,t,2.2,-5,.1,r=.5); note("hood","pno",m,t,1.6,-13,-.1,r=.5)
t=END+3*B; hit("hood",M+"metal_hit4.wav",t,-13,-.1,-7,.4,r=.2); put("hood",noise(.03,500,3500,[3,1,.2,0]),t-.01,-10)
# falling into her: air, a low swell, and the drum coming up underneath
put("hood",noise(2.1*B,90,1600,[0,.04,.12,.35,1]),NAME-2.1*B,5); put("hood",noise(1.6*B,30,110,[0,.1,.4,1]),NAME-1.6*B,5)
for q in range(8): put("hood",noise(.10,40,140,[3,1,.2,0]),NAME-(8-q)*B/4,-7+1.6*q)
# -- the name. It breaks on the stone, climbs two bars, and comes home in the major.
t=NAME; FIN=NAME+8*B
crowd(t,10,7); crowd(t+.012,5,7,False); sub(t,7,140,28,1.4); iron(t,-3); braam(t,2.2,3); toll(t,1); timp(38,t,0)
hit("perc",P+"varMetal/Gong/gong_hit_ff.wav",t,-3,.1,-6,5,r=2)
drone(t,8*B,-3,env=(1.2,1,1.2)); drone(FIN,5.2,-3,env=(1.4,1,.7,.4,.2))
# the tune, everyone, over a bass that walks up to the last chord
W=[(0,2,53,26,(50,57,62)),(2,2,52,33,(52,57,61)),(4,2,53,34,(53,58,62)),(6,1,55,31,(50,55,58)),(7,1,57,33,(52,57,61))]
for q,(b,l,m,ba,ch) in enumerate(W):
    t=NAME+b*B; d=l*B*.97; g=q*.5
    floor(ba,t,l*B,-5); braam(t,min(d,1.1),-2+g,ba)
    men(m,t,d,3+g,("o","a"),13,a=.015,r=.15); men(m+12,t,d,0+g,("a","a"),11,a=.015,r=.15)
    horns(m+12,t,d,1+g); trumpets(m+12,t,d,-3+g); vc(m,t,d,2)
    for k,c in enumerate(ch): note("strings","vlt",c+12,t,d,-8+g,-.5+.4*k,a=.05,r=.12,k=1)
for b in range(7):
    t=NAME+b*B; a=-1 if b<4 else 1
    for i,c in enumerate("X..x" if b%2==0 else "..x." if b<6 else "x.xx"):
        if c!="." and b+i: full5(t+i*ST,(1 if c=="X" else -2)+a)
    for i in range(4): tom(t+i*ST,-7+a+.5*b,(-1)**i*.45)
    if b%2==0 and b: timp({2:45,4:46,6:43}[b],t,-3)
rise(NAME+4*B,4*B,1); roll(45,NAME+6*B,2*B,-3)
# home
t=FIN; crowd(t,11,7); crowd(t+.012,6,7,False); sub(t,8,140,28,1.8); iron(t,-2); braam(t,3.4,4); toll(t,3); timp(38,t,1); bell("D5_v4_1",t+.01,0,.2); bell("A4_v4_1",t+.02,-1,-.2)
hit("perc",P+"varMetal/Gong/gong_hit_ff.wav",t,0,.1,-6,6,r=2.5)
for m,g in((38,4),(50,3),(53,1),(57,0),(62,2),(65,-1)): men(m,t,3.2,g,("a","o"),11,a=.01,r=1.6)
for m,g in((50,1),(57,-1),(62,1),(65,-1)): horns(m,t,3.0,g)
trumpets(69,t,2.6,-4); trumpets(74,t,2.6,-5); vc(50,t,3.2,1)
for k,m in enumerate((62,65,69,74,77)): note("strings","vlt",m,t,4.6,-9,-.6+.3*k,a=.1,r=1.2,env=[1,.8,.6,.35,.15],k=1)
# what is left in the air: the music box again, and a slow heart
for k,(b,m) in enumerate(((2,77),(3,76),(4,77),(5.5,75))): note("bells","glk",m,t+b*B,2.4,-7-k,(-1)**k*.3,r=.8)
# no heartbeat: only voices and air at the end
# the lights go out. Voices a half step apart, very low, and air moving through the room.
drone(t+3*B,6.5*B,-5,env=(.3,1,1,.7,.2))
men(38,t+3*B,5.8*B,-6,("o","o"),9,a=1.0,r=.9); men(39,t+4*B,4.8*B,-8,("o","o"),7,a=1.0,r=.9); men(50,t+3.5*B,5*B,-12,("o","a"),7,a=1.2,r=.9); men(51,t+4.5*B,4.2*B,-13,("o","a"),7,a=1.0,r=.9)
put("fx",noise(1.9,350,2600,[0,.3,.8,1,.4,0]),t+4*B,-20,-.35); put("fx",noise(1.6,900,5200,[0,.2,1,.3,0]),t+4.4*B,-26,.4)
# -- the hands
keys(bar(5,3),25)
OFF=lambda t:0
keys(bar(7,3),25)
X=bar(8)
floor(26,X+2*B-.1,2*B+.2,-8); floor(26,X+4*B-.1,2*B+.2,-8); drone(X,BAR*2.3,-6,env=(1,1,1))
row(8,"X..x....x.....x.",full5,-3); row(8,"..o..oo...o..oxo",tom,-4.5,p=-.4); row(8,"o.-.o.-.o.-.o.-.",rim,-3); iron(bar(8,3),-12)
for k,m in enumerate((55,53)): t=X+2*k*B; vc(m,t,2*B*.95,1); note("tune","va",m+12,t,2*B*.95,-6,.3,a=.10,r=.3,k=-1); men(m,t,2*B*.9,-6,("o","a"),9,a=.05)
# the engine: low strings in sixteenths, from the code to the last hit
def engine(t0,beats,root,g,top=False):
    q=[0,0,12,0,7,0,12,3]
    for i in range(int(beats*4)):
        t=t0+i*ST; c=root+q[i%8]; a=(3 if i%4==0 else 0)+rng.normal(0,.5)
        note("spic","vcs",c+12,t,.20,g+a,.35,a=.001,r=.07); note("spic","vas",c+24,t,.18,g-3+a,-.3,a=.001,r=.07)
        if top: note("spic","vls",c+36,t,.16,g-6+a,-.55,a=.001,r=.06)
for b in range(3): engine(bar(7+b),4,26 if b<2 else 26,-9+1.5*b)
engine(bar(10),4,26,-4)
for k,m in enumerate((26,33,34,31)): engine(bar(11)+2*k*B,2,m if m<33 else m-12,-3,True)
engine(bar(13),4,21,-2,True)
N2=NAME+BAR
for b,l,m in((0,2,26),(2,2,21),(4,2,22),(6,1,19),(7,1,21)): engine(N2+b*B,l,m,-3+.4*b,True)
END+=BAR; NAME+=BAR
ARC=([0,4.6,7.5,9.3,14,18.6,20.9,22.8,27.9,30.3,34.3,39.5,39.7,45.5],[2,2,2,-1,0,1,1.5,0,-1,0,0,1.5,2.5,2.5])
def ir(t60,pre,damp,seed):
    q=np.random.default_rng(seed); L=int(t60*1.15*SR); x=q.normal(size=(L,2)); t=np.arange(L)/SR; out=np.zeros((L,2)); ed=[60,250,800,2400,6500,14000]
    for j in range(5): out+=sosfilt(butter(2,[ed[j],ed[j+1]],"band",fs=SR,output="sos"),x,axis=0)*np.exp(-6.91*t/(t60*[1.15,1,.85,.55*damp,.3*damp][j]))[:,None]*[1,1,.8,.5,.25][j]
    out[:int(.03*SR)]*=np.linspace(0,1,int(.03*SR))[:,None]; out=np.vstack([np.zeros((int(pre*SR),2)),out])
    for k in range(9): i=int(q.uniform(.011,.075)*SR); out[i,k%2]+=q.choice([-1,1])*q.uniform(6,14)
    return out/np.sqrt((out**2).sum(0).mean())


def comp(x,th,ratio,at=.004,re=.11,mk=0):
    e=np.abs(x).max(1); ds=48; e=e[:len(e)//ds*ds].reshape(-1,ds).max(1); y=np.zeros(len(e)); g=0; ca=np.exp(-ds/SR/at); cr=np.exp(-ds/SR/re)
    for i,v in enumerate(e): c=ca if v>g else cr; g=c*g+(1-c)*v; y[i]=g
    G=np.minimum(1,(np.maximum(y,1e-9)/th)**(1/ratio-1)); return x*np.interp(np.arange(len(x)),np.arange(len(G))*ds,G)[:,None]*10**(mk/20)

n=len(bus["perc"])
RM=ir(2.5,.018,1.0,11); short=ir(.7,.004,1.2,6); toy=ir(1.1,.006,1.3,8)
send=dict(spic=-11,perc=-10,sub=-60,voice=-5,braam=-10,low=-13,tune=-7,strings=-8,brass=-8,bells=-5,organ=-9,fx=-10,dry=-14,hood=-13)
trim=dict(spic=7,perc=-3,sub=-2,voice=12,braam=1,low=3,organ=0,tune=6,brass=5,bells=2,fx=3,dry=11,strings=3,hood=6)
pk=np.abs(bus["perc"]).max(); d0=bus["perc"]; bus["perc"]=comp(d0,.35*pk,2.2)+.10*pk*np.tanh(comp(d0,.12*pk,5,.001,.09)*5/pk)
hush=np.ones(n); a,b=int(END*SR),int(NAME*SR); hush[a:b]=np.exp(-np.arange(b-a)/SR/.05); breath=np.ones(n); a,b=int((bar(9)-.10)*SR),int(bar(9)*SR); pass
arc=np.interp(np.arange(n)/SR,ARC[0],ARC[1])
stems={}; mix=np.zeros((n,2))
for k,x in bus.items():
    if not np.abs(x).max(): continue
    x=x*10**(trim.get(k,0)/20)*(1 if k=="hood" else 10**(arc/20)[:,None]); I_=dict(dry=short,hood=toy).get(k,RM)
    w=np.stack([fftconvolve(x[:,c],I_[:,c])[:n] for c in(0,1)],1)*10**(send.get(k,-9)/20) if k!="sub" else 0*x
    y=(x+w)*breath[:,None]; stems[k]=y if k=="hood" else y*hush[:,None]
q=np.abs(stems["perc"]).max(1); q=np.convolve(q,np.ones(960)/960,"same"); d=1-.38*np.clip(q/(.35*q.max()),0,1)
for k,x in stems.items(): mix+=x if k in("perc","sub","dry","fx","hood") else x*d[:,None]
mix=sosfiltfilt(butter(2,27,"high",fs=SR,output="sos"),mix,axis=0)[:round(T*SR)]
mix-=.22*sosfilt(butter(1,[190,460],"band",fs=SR,output="sos"),mix,axis=0); mix+=.30*sosfilt(butter(1,2500,"high",fs=SR,output="sos"),mix,axis=0)
mix[:240]*=np.linspace(0,1,240)[:,None]; f=int(.9*SR); mix[-f:]*=np.cos(np.linspace(0,np.pi/2,f))[:,None]
top=np.quantile(np.abs(mix).max(1),.9985); mix=np.tanh(mix/top*1.15)/np.tanh(1.15); mix*=.84/np.abs(mix).max()
sf.write(sys.argv[2],mix,SR,subtype="FLOAT")
print("bar   ","".join(f"{j+1:7d}" for j in range(20)))
db=lambda x:20*np.log10(np.sqrt((x**2).mean())+1e-9)
print("MIX   ","".join(f"{db(mix[int(j*BAR*SR):int((j+1)*BAR*SR)]):7.1f}" for j in range(20)))
for k,x in stems.items(): print(f"{k:7s}","".join(f"{max(-99,db(x[int(j*BAR*SR):int((j+1)*BAR*SR)])):7.1f}" for j in range(20)))
