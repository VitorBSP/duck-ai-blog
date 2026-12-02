# export_glb.py — Blender 4.x / 5.x
# PowerShell: blender -b -P export_glb.py

import bpy
import os
import math
from mathutils import Vector

IMPORT_FBX     = os.path.abspath("C:\\Users\\user\\Downloads\\tripo_rigging_ecfcfe53-c799-486d-b9e2-2430e625f3f5.fbx")
OUT_GLB         = os.path.abspath(os.path.join("..", "models", "duck-rigged.glb"))
MODEL_ROT_Z_DEG = -90.0  # use o mesmo valor validado no blend.py (ex.: 180.0 se veio de costas)

os.makedirs(os.path.dirname(OUT_GLB), exist_ok=True)

for obj in list(bpy.data.objects):
    bpy.data.objects.remove(obj, do_unlink=True)

bpy.ops.import_scene.fbx(filepath=IMPORT_FBX)
rig = next(o for o in bpy.context.scene.objects if o.type == 'ARMATURE')
meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']

if abs(MODEL_ROT_Z_DEG) > 1e-4:
    rig.rotation_euler.z += math.radians(MODEL_ROT_Z_DEG)
    bpy.context.view_layer.update()

depsgraph = bpy.context.evaluated_depsgraph_get()
pts = [m.evaluated_get(depsgraph).matrix_world @ Vector(c) for m in meshes for c in m.evaluated_get(depsgraph).bound_box]
height = max(1e-5, max(p.z for p in pts) - min(p.z for p in pts))
rig.scale *= 1.80 / height
bpy.context.view_layer.update()

pts = [m.evaluated_get(depsgraph).matrix_world @ Vector(c) for m in meshes for c in m.evaluated_get(depsgraph).bound_box]
cx = (min(p.x for p in pts) + max(p.x for p in pts)) * 0.5
cy = (min(p.y for p in pts) + max(p.y for p in pts)) * 0.5
min_z = min(p.z for p in pts)
rig.location -= Vector((cx, cy, min_z))
bpy.context.view_layer.update()

try:
    bpy.ops.export_scene.gltf(
        filepath=OUT_GLB,
        export_format='GLB',
        export_yup=True,
        export_apply=False,
        export_image_format='WEBP',
        export_image_quality=82,
    )
except TypeError:
    bpy.ops.export_scene.gltf(
        filepath=OUT_GLB,
        export_format='GLB',
        export_yup=True,
        export_apply=False,
    )

print("GLB exportado com sucesso em:", OUT_GLB)