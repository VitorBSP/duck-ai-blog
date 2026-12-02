# duck_fbx_grid.py — Blender 4.x / 5.x
# PowerShell: blender -b -P duck_fbx_grid.py

import bpy
import os
import math
import json
from mathutils import Vector, Matrix

# ── CONFIG ───────────────────────────────────────────────────────────────────
IMPORT_FBX     = os.path.abspath("C:\\Users\\user\\Downloads\\tripo_rigging_ecfcfe53-c799-486d-b9e2-2430e625f3f5.fbx")
OUT_DIR        = os.path.abspath("grid")

COLS, ROWS     = 11, 7              # 77 frames
MIRROR_HALF    = False              # True = renderiza só centro+direita (42 frames)
PREVIEW_ONLY   = False               # True = gera só 5 poses de teste primeiro

YAW_RANGE      = (-50.0, 50.0)      # esquerda -> direita
PITCH_RANGE    = (-22.0, 28.0)      # cima -> baixo
RES            = (560, 600)
SAMPLES        = 24
QUALITY        = 82
TRANSPARENT_BG = True

MODEL_ROT_Z_DEG = -90.0               # mude para 180.0 se vier de costas
YAW_SIGN        = 1.0               # inverta para -1.0 se olhar para o lado oposto
PITCH_SIGN      = 1.0               # inverta para -1.0 se cima/baixo ficar invertido
NECK_SHARE      = 0.30              # 30% em Head_0, 70% em Head_1
# ─────────────────────────────────────────────────────────────────────────────

os.makedirs(OUT_DIR, exist_ok=True)


def clear_scene():
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)


def find_pose_bone(rig, suffix: str):
    suffix_low = suffix.lower()
    for pb in rig.pose.bones:
        if pb.name.lower().endswith(suffix_low):
            return pb
    return None


def import_rigged_fbx(filepath: str):
    if not os.path.isfile(filepath):
        raise FileNotFoundError(f"FBX não encontrado: {filepath}")

    bpy.ops.import_scene.fbx(filepath=filepath)
    rigs = [o for o in bpy.context.scene.objects if o.type == 'ARMATURE']
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']

    if not rigs or not meshes:
        raise RuntimeError("Armature ou Mesh não encontrados no FBX.")

    rig = rigs[0]
    print("Ossos encontrados no FBX:", [b.name for b in rig.pose.bones])

    if abs(MODEL_ROT_Z_DEG) > 1e-4:
        rig.rotation_euler.z += math.radians(MODEL_ROT_Z_DEG)
        bpy.context.view_layer.update()

    # Calcula bounding box mundial das malhas para centralizar e escalar o rig
    depsgraph = bpy.context.evaluated_depsgraph_get()
    all_pts = []
    for m in meshes:
        m_eval = m.evaluated_get(depsgraph)
        for corner in m_eval.bound_box:
            all_pts.append(m_eval.matrix_world @ Vector(corner))

    min_x = min(p.x for p in all_pts); max_x = max(p.x for p in all_pts)
    min_y = min(p.y for p in all_pts); max_y = max(p.y for p in all_pts)
    min_z = min(p.z for p in all_pts); max_z = max(p.z for p in all_pts)

    height = max(1e-5, max_z - min_z)
    scale_factor = 1.80 / height
    rig.scale *= scale_factor
    bpy.context.view_layer.update()

    # Recalcula centro após escala para apoiar os pés em Z=0
    all_pts = []
    for m in meshes:
        m_eval = m.evaluated_get(depsgraph)
        for corner in m_eval.bound_box:
            all_pts.append(m_eval.matrix_world @ Vector(corner))

    cx = (min(p.x for p in all_pts) + max(p.x for p in all_pts)) * 0.5
    cy = (min(p.y for p in all_pts) + max(p.y for p in all_pts)) * 0.5
    min_z = min(p.z for p in all_pts)

    rig.location -= Vector((cx, cy, min_z))
    bpy.context.view_layer.update()

    for pb in rig.pose.bones:
        pb.rotation_mode = 'QUATERNION'
        pb.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)

    return rig


def apply_armature_rotation(pb, yaw_rad: float, pitch_rad: float):
    if pb is None:
        return
    rig_3x3 = pb.id_data.matrix_world.to_3x3()
    bone_world = (rig_3x3 @ pb.bone.matrix_local.to_3x3()).normalized()
    r_world = Matrix.Rotation(yaw_rad, 3, 'Z') @ Matrix.Rotation(pitch_rad, 3, 'X')
    r_local = bone_world.inverted() @ r_world @ bone_world
    pb.rotation_mode = 'QUATERNION'
    pb.rotation_quaternion = r_local.to_quaternion()

def set_pose(rig, yaw_deg: float, pitch_deg: float):
    b_neck = find_pose_bone(rig, "Head_0")
    b_head = find_pose_bone(rig, "Head_1") or b_neck

    y = math.radians(yaw_deg * YAW_SIGN)
    p = math.radians(pitch_deg * PITCH_SIGN)

    if b_neck and b_head and b_neck != b_head:
        apply_armature_rotation(b_neck, y * NECK_SHARE, p * NECK_SHARE)
        apply_armature_rotation(b_head, y * (1.0 - NECK_SHARE), p * (1.0 - NECK_SHARE))
    else:
        apply_armature_rotation(b_head, y, p)


def setup_scene():
    sc = bpy.context.scene
    engines = bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items.keys()
    sc.render.engine = 'BLENDER_EEVEE_NEXT' if 'BLENDER_EEVEE_NEXT' in engines else 'BLENDER_EEVEE'
    sc.eevee.taa_render_samples = SAMPLES

    sc.render.resolution_x, sc.render.resolution_y = RES
    sc.render.resolution_percentage = 100
    sc.render.film_transparent = TRANSPARENT_BG

    sc.render.image_settings.file_format = 'WEBP'
    sc.render.image_settings.color_mode = 'RGBA' if TRANSPARENT_BG else 'RGB'
    sc.render.image_settings.quality = QUALITY

    sc.view_settings.view_transform = 'AgX'
    sc.view_settings.look = 'AgX - Punchy'

    sc.world = bpy.data.worlds.new("ObsidianWorld")
    sc.world.use_nodes = True
    bg = sc.world.node_tree.nodes["Background"]
    bg.inputs[0].default_value = (0.027, 0.035, 0.051, 1.0)
    bg.inputs[1].default_value = 0.35

    bpy.ops.object.camera_add(location=(0.0, -4.5, 1.02), rotation=(math.radians(90), 0.0, 0.0))
    cam = bpy.context.object
    cam.data.lens = 65.0
    sc.camera = cam

    # Iluminação simétrica com rim teal e fill âmbar
    lights = [
        (( 0.0, -3.4, 2.7), 320, 2.6, (1.00, 0.99, 0.98)),
        ((-2.4,  1.6, 2.2), 180, 1.8, (0.25, 0.85, 0.80)),
        (( 2.4,  1.6, 2.2), 180, 1.8, (0.25, 0.85, 0.80)),
        (( 0.0, -2.2, 0.3),  75, 2.0, (1.00, 0.78, 0.45)),
    ]
    for loc, energy, size, color in lights:
        bpy.ops.object.light_add(type='AREA', location=loc)
        l = bpy.context.object
        l.data.energy = energy
        l.data.size = size
        l.data.color = color
        d = Vector((0.0, 0.0, 1.10)) - l.location
        l.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()


def render_all(rig):
    sc = bpy.context.scene
    if PREVIEW_ONLY:
        tests = [
            ("preview_center", 0.0, 0.0),
            ("preview_right",  YAW_RANGE[1], 0.0),
            ("preview_left",   YAW_RANGE[0], 0.0),
            ("preview_up",     0.0, PITCH_RANGE[0]),
            ("preview_down",   0.0, PITCH_RANGE[1]),
        ]
        for name, yaw, pitch in tests:
            set_pose(rig, yaw, pitch)
            sc.render.filepath = os.path.join(OUT_DIR, name)
            bpy.ops.render.render(write_still=True)
            print(f"[PREVIEW] {name}.webp (yaw={yaw:+.1f}, pitch={pitch:+.1f})")
        return

    start_col = COLS // 2 if MIRROR_HALF else 0
    total = ROWS * (COLS - start_col)
    count = 0
    for row in range(ROWS):
        pitch = PITCH_RANGE[0] + row * (PITCH_RANGE[1] - PITCH_RANGE[0]) / max(1, ROWS - 1)
        for col in range(start_col, COLS):
            yaw = YAW_RANGE[0] + col * (YAW_RANGE[1] - YAW_RANGE[0]) / max(1, COLS - 1)
            set_pose(rig, yaw, pitch)
            sc.render.filepath = os.path.join(OUT_DIR, f"f_{row:02d}_{col:02d}")
            bpy.ops.render.render(write_still=True)
            count += 1
            print(f"[{count}/{total}] f_{row:02d}_{col:02d}.webp")

    set_pose(rig, 0.0, 0.0)
    sc.render.filepath = os.path.join(OUT_DIR, "poster")
    bpy.ops.render.render(write_still=True)

    with open(os.path.join(OUT_DIR, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump({
            "cols": COLS, "rows": ROWS, "mirrored": MIRROR_HALF,
            "startCol": start_col, "yaw": list(YAW_RANGE), "pitch": list(PITCH_RANGE),
            "width": RES[0], "height": RES[1], "frame": "f_{row:02d}_{col:02d}.webp"
        }, f, indent=2)


clear_scene()
duck_rig = import_rigged_fbx(IMPORT_FBX)
setup_scene()
render_all(duck_rig)
print("Concluído em:", OUT_DIR)