import bpy, os

BASE_DIR   = os.path.dirname(os.path.abspath(__file__))
IMPORT_FBX = os.path.join("C:\\Users\\user\\Downloads\\tripo_rigging_ecfcfe53-c799-486d-b9e2-2430e625f3f5.fbx")

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)

bpy.ops.import_scene.fbx(filepath=IMPORT_FBX)
rig = next(o for o in bpy.context.scene.objects if o.type == 'ARMATURE')

for b in rig.data.bones:
    parent = b.parent.name if b.parent else "NONE"
    h = rig.matrix_world @ b.head_local
    print(f"{b.name:22s} | parent={parent:20s} | pos=({h.x:+.2f}, {h.y:+.2f}, {h.z:+.2f})")