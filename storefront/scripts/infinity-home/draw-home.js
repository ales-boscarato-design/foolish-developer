/*! Three.js is distributed under the MIT license. See THREE-LICENSE.txt. */
import { WebGLRenderer, Scene, PerspectiveCamera, BufferGeometry, BufferAttribute, Mesh, MeshStandardMaterial, Color, HemisphereLight, DirectionalLight, ACESFilmicToneMapping, SRGBColorSpace } from 'three'

export function drawHome(surface, data) {
  const view = new DataView(data)
  if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(8, true) !== data.byteLength) throw Error('Invalid CAD')
  const jsonSize = view.getUint32(12, true)
  const gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, jsonSize)))
  const bin = 28 + jsonSize
  const bytes = id => bin + gltf.bufferViews[id].byteOffset
  const [positions, indices, morph] = gltf.accessors
  const sparse = morph.sparse
  const count = positions.count
  const positionsArr = new Float32Array(data, bytes(positions.bufferView), count * 3)
  const indexArr = new Uint16Array(data, bytes(indices.bufferView), indices.count)
  const morphIndex = new Uint16Array(data, bytes(sparse.indices.bufferView), sparse.count)
  const morphValues = new Float32Array(data, bytes(sparse.values.bufferView), sparse.count * 3)
  const morphArr = new Float32Array(count * 3)
  for (let i=0; i<morphIndex.length; i++) morphArr.set(morphValues.subarray(i*3,i*3+3),morphIndex[i]*3)
  const geom = new BufferGeometry()
  geom.setIndex(new BufferAttribute(indexArr, 1))
  geom.setAttribute('position', new BufferAttribute(positionsArr,3))
  geom.morphAttributes.position = [new BufferAttribute(morphArr,3)]
  geom.morphTargetsRelative = true
  const scene = new Scene()
  scene.background = new Color(0x000000)
  const material = new MeshStandardMaterial({ color:0xca9f91, roughness:.74, flatShading:true })
  material.onBeforeCompile = shader => {
    shader.vertexShader = 'varying vec3 skinLoc;\n' + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nskinLoc = position;')
    shader.fragmentShader = `varying vec3 skinLoc;
      float hashCell(vec3 c){return fract(sin(dot(mod(c,8192.),vec3(127.1,311.7,74.7)))*43758.5453);}
      float pigment(vec3 p){vec3 i=floor(p),u=fract(p);u=u*u*(3.-2.*u);
        return mix(mix(mix(hashCell(i),hashCell(i+vec3(1,0,0)),u.x),mix(hashCell(i+vec3(0,1,0)),hashCell(i+vec3(1,1,0)),u.x),u.y),
        mix(mix(hashCell(i+vec3(0,0,1)),hashCell(i+vec3(1,0,1)),u.x),mix(hashCell(i+vec3(0,1,1)),hashCell(i+vec3(1,1,1)),u.x),u.y),u.z);}
      ` + shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb *= .90 + .19*pigment(skinLoc*550.) + .085*pigment(skinLoc*1900.) + .028*pigment(skinLoc*4900.);`)
  }
  const secondMaterial=material.clone()
  secondMaterial.color.setHex(0xc69b8c)
  secondMaterial.onBeforeCompile=material.onBeforeCompile
  const left = new Mesh(geom,material), right = new Mesh(geom,secondMaterial)
  left.position.x = gltf.extras.left
  scene.add(left,right,new HemisphereLight(0xffe8dd,0x3c2520,.38))
  const withLight = (x,y,z, tint, power) => {
    const light = new DirectionalLight(tint,power); light.position.set(x,y,z);scene.add(light)
  }
  withLight(-.42,.51,.5,0xffeee0,2.1)
  withLight(.21,.36,-.65,0xffdcc2,.9)
  withLight(.39,.17,.48,0xffffff,.30)
  const renderer = new WebGLRenderer({antialias:true,alpha:false,powerPreference:'low-power'})
  let shaderFailed = false
  renderer.debug.onShaderError = () => { shaderFailed = true }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1,1.5))
  renderer.outputColorSpace = SRGBColorSpace
  renderer.toneMapping = ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.02
  const camera = new PerspectiveCamera(gltf.extras.cameraYFov,1.6,.01,4)
  const poses=gltf.extras.poses
  const p=new Float32Array(8)
  let oldW=0,oldH=0
  function render(t){
    const width=surface.clientWidth, height=surface.clientHeight
    if (!width || !height) return
    if(width!==oldW || height!==oldH){
      oldW=width;oldH=height;renderer.setSize(width,height,false)
      camera.aspect=width/height;camera.updateProjectionMatrix()
    }
    const n=t*(poses.length-1), i=Math.floor(n), fraction=n-i
    const a=poses[i],b=poses[Math.min(i+1,poses.length-1)]
    for(let k=0;k<8;k++)p[k]=a[k]+(b[k]-a[k])*fraction
    right.position.x=p[0];right.morphTargetInfluences[0]=p[1]
    camera.position.set(p[2],p[3],p[4]);camera.lookAt(p[5],p[6],p[7])
    renderer.render(scene,camera)
    // Three can report a shader failure without throwing; let the controller restore the poster.
    if (shaderFailed) throw Error('Home shader failed to compile or link')
  }
  surface.append(renderer.domElement)
  return { canvas:renderer.domElement, render, dispose(){geom.dispose();material.dispose();secondMaterial.dispose();renderer.dispose();renderer.domElement.remove()} }
}
