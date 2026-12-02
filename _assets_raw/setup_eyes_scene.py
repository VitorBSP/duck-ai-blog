# setup_eyes_scene.py — Blender 4.x / 5.x
import bpy
import os
import math
import bmesh
from mathutils import Vector

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
IN_GLB   = os.path.abspath(os.path.join(BASE_DIR, "..", "public", "models", "duck-rigged.glb"))
OUT_BLEND = os.path.join(BASE_DIR, "duck_eyes.blend")

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)

bpy.ops.import_scene.gltf(filepath=IN_GLB)
rig = next(o for o in bpy.context.scene.objects if o.type == 'ARMATURE')
head_bone = next(b for b in rig.pose.bones if b.name.lower().endswith("head_1"))

# Material dos olhos (preto brilhante para refletir a luz do cursor)
mat_eye = bpy.data.materials.new("DuckEyeMat")
mat_eye.use_nodes = True
bsdf_e = mat_eye.node_tree.nodes.get("Principled BSDF")
bsdf_e.inputs["Base Color"].default_value = (0.015, 0.02, 0.03, 1.0)
bsdf_e.inputs["Roughness"].default_value = 0.08
bsdf_e.inputs["Coat Weight"].default_value = 1.0 if "Coat Weight" in bsdf_e.inputs else 0.0

# Material das pálpebras (verde-água das penas)
mat_lid = bpy.data.materials.new("DuckEyelidMat")
mat_lid.use_nodes = True
bsdf_l = mat_lid.node_tree.nodes.get("Principled BSDF")
bsdf_l.inputs["Base Color"].default_value = (0.09, 0.38, 0.42, 1.0)
bsdf_l.inputs["Roughness"].default_value = 0.65

def parent_to_head(obj):
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = rig
    rig.data.bones.active = head_bone.bone
    bpy.ops.object.parent_set(type='BONE', keep_transform=True)

def create_eye(name, loc):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=16, radius=0.042, location=loc)
    eye = bpy.context.active_object
    eye.name = name
    bpy.ops.object.shade_smooth()
    eye.data.materials.append(mat_eye)
    parent_to_head(eye)
    return eye

def create_eyelid(name, loc):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=16, radius=0.048, location=loc)
    lid = bpy.context.active_object
    lid.name = name
    # Remove a metade inferior para virar uma concha de pálpebra superior
    bm = bmesh.new()
    bm.from_mesh(lid.data)
    to_del = [v for v in bm.verts if v.co.z < -0.002]
    bmesh.ops.delete(bm, geom=to_del, context='VERTS')
    bm.to_mesh(lid.data)
    bm.free()
    bpy.ops.object.shade_smooth()
    lid.data.materials.append(mat_lid)
    # Começa aberta (inclinada para trás)
    lid.rotation_euler.x = math.radians(-55.0)
    parent_to_head(lid)
    return lid

# Posições iniciais aproximadas atrás dos óculos (ajuste fino no Blender GUI)
# No Blender o pato olha para -Y: +X é a esquerda do pato (L), -X é a direita (R)
pos_L = Vector(( 0.085, -0.22, 1.44))
pos_R = Vector((-0.085, -0.22, 1.44))

create_eye("DuckEye_L", pos_L)
create_eye("DuckEye_R", pos_R)
create_eyelid("DuckEyelid_L", pos_L)
create_eyelid("DuckEyelid_R", pos_R)

bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND)
print("Cena pronta salva em:", OUT_BLEND)