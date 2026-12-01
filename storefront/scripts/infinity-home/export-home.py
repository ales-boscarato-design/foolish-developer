"""Export the unmodified Blender CAD mesh, morph and sampled rig to glTF binary."""
import array, json, math, struct, sys
from pathlib import Path
import bpy
from mathutils import Vector
from bpy_extras.object_utils import world_to_camera_view

out=Path(sys.argv[sys.argv.index('--')+1]);out.parent.mkdir(parents=True,exist_ok=True)
s=bpy.data.scenes['02 | Innesto da sopra / 16x9'];bpy.context.window.scene=s
camera=s.camera;camera.animation_data_clear(); camera.data.lens=43
s.render.resolution_x,s.render.resolution_y=720,450;s.render.resolution_percentage=100
A,B=sorted((o for o in s.objects if o.type=='MESH'),key=lambda o:o.name)
s.frame_set(1)
mesh=B.data; mesh.calc_loop_triangles(); basis,key=mesh.shape_keys.key_blocks
assert len(mesh.vertices)==len(A.data.vertices)==17616
assert max((a.co-b.co).length for a,b in zip(A.data.vertices,basis.data,strict=True))<1e-8
assert tuple(A.rotation_euler)==tuple(B.rotation_euler)==(0,0,0)
# Convert Blender +Z up to glTF +Y up, with matching winding.
def xyz(v):return (v[0],v[2],-v[1])
poses=[]
clamp=lambda x:min(1.,max(0.,x))
def smooth(x):
    n=clamp(x);return n*n*(3-2*n)
def lerp(x,y,t):return x+(y-x)*t
for i in range(129):
    t=i/128; f=1+47*clamp((t-.25)/.67); n=math.floor(f); s.frame_set(n,subframe=f-n)
    x=B.location.x + .46*(1-smooth(t/.37)) if f<=11 else B.location.x
    target=Vector((lerp(-.075,.008,smooth((t-.03)/.62)),.004,.003))
    cam=target+Vector((.12,-.36,.63)).normalized()*lerp(.435,.54,smooth((t-.03)/.62))
    camera.location=cam;camera.rotation_euler=(target-cam).to_track_quat('-Z','Y').to_euler()
    poses.append([x,key.value,*xyz(cam),*xyz(target)])
    if i in (0,128):
        bpy.context.view_layer.update(); old=B.location.x; B.location.x=x; bpy.context.view_layer.update()
        for ob in (A,B):
            c=[world_to_camera_view(s,camera,ob.matrix_world@v.co) for v in ob.data.vertices]
            if i==0 and ob==B: assert all(v.x>1 for v in c)
            else: assert all(.035<v.x<.965 and .04<v.y<.96 for v in c), (i,ob.name)
        B.location.x=old
raw=bytearray();views=[];access=[]
def chunk(data,ct,kind,mm=False):
    raw.extend(b'\0'*(-len(raw)%4)); start=len(raw); data=list(data); dim=1 if kind=='SCALAR' else 3
    raw.extend(array.array('f' if ct==5126 else 'H',data).tobytes()); views.append({'buffer':0,'byteOffset':start,'byteLength':len(raw)-start})
    a={'bufferView':len(views)-1,'componentType':ct,'count':len(data)//dim,'type':kind}
    if mm:
        a['min']=[min(data[i::dim]) for i in range(dim)];a['max']=[max(data[i::dim]) for i in range(dim)]
    access.append(a);return len(access)-1
pos=chunk((c for v in basis.data for c in xyz(v.co)),5126,'VEC3',True)
ind=chunk((i for tri in mesh.loop_triangles for i in tri.vertices),5123,'SCALAR')
deltas=[(i,xyz(k.co-v.co)) for i,(k,v) in enumerate(zip(key.data,basis.data,strict=True)) if (k.co-v.co).length>0]
sp=chunk((i for i,_ in deltas),5123,'SCALAR'); dv=chunk((x for _,d in deltas for x in d),5126,'VEC3')
spv=access[sp]['bufferView'];dvv=access[dv]['bufferView'];del access[sp:]
access.append({'componentType':5126,'count':len(basis.data),'type':'VEC3','sparse':{'count':len(deltas),'indices':{'bufferView':spv,'componentType':5123},'values':{'bufferView':dvv}}})
raw.extend(b'\0'*(-len(raw)%4))
doc={'asset':{'version':'2.0','generator':'FOOLISH CAD / Blender'},'scene':0,'scenes':[{'nodes':[0]}], 'nodes':[{'mesh':0,'name':'Pelle CAD'}], 'meshes':[{'primitives':[{'attributes':{'POSITION':pos},'indices':ind,'targets':[{'POSITION':2}]}],'weights':[0]}], 'accessors':access,'buffers':[{'byteLength':len(raw)}],'bufferViews':views,'extras':{'cameraYFov':math.degrees(2*math.atan(36/1.6/(2*camera.data.lens))), 'left':A.location.x,'poses':[[round(v,7) for v in p] for p in poses]}}
js=json.dumps(doc,separators=(',',':')).encode();js+=b' '*(-len(js)%4)
out.write_bytes(struct.pack('<III',0x46546c67,2,28+len(js)+len(raw))+struct.pack('<II',len(js),0x4e4f534a)+js+struct.pack('<II',len(raw),0x004e4942)+raw)
print('HOME_CAD_OK',len(basis.data),len(mesh.loop_triangles),len(deltas),len(poses),out.stat().st_size)
