# Cartoon character portraits for LLM Blackjack, built from primitives and rendered
# with toon shading + inverted-hull outlines. Run headless:
#
#   blender -b --factory-startup -P art/characters.py -- --out web/public/art/characters
#   blender -b --factory-startup -P art/characters.py -- --only vince --expr neutral,happy --out /tmp/x
#
# Every character is rendered in each expression: neutral, happy, sad, thinking, shock.

import argparse
import math
import os
import sys

import bmesh
import bpy
from mathutils import Vector

EXPRESSIONS = ["neutral", "happy", "sad", "thinking", "shock"]

# ---------------------------------------------------------------------------
# Scene helpers


def reset_scene():
    for coll in (bpy.data.objects, bpy.data.meshes, bpy.data.curves, bpy.data.materials,
                 bpy.data.lights, bpy.data.cameras, bpy.data.fonts):
        for block in list(coll):
            coll.remove(block)


_materials = {}


def lin(rgb):
    """Colours below are written in sRGB (like a colour picker); Blender wants linear."""
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb)


def toon(name, rgb, shadow=0.74, rim=True):
    """Two-tone cel material: base color, darker band in shadow, plain emission output."""
    key = (name, tuple(rgb), shadow)
    if key in _materials and _materials[key].name in bpy.data.materials:
        return _materials[key]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    diffuse = nt.nodes.new("ShaderNodeBsdfDiffuse")
    to_rgb = nt.nodes.new("ShaderNodeShaderToRGB")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.interpolation = "CONSTANT"
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (shadow, shadow, shadow, 1)
    ramp.color_ramp.elements[1].position = 0.2
    ramp.color_ramp.elements[1].color = (1, 1, 1, 1)
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs["Factor"].default_value = 1.0
    mix.inputs[6].default_value = (*lin(rgb), 1)
    emit = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(diffuse.outputs["BSDF"], to_rgb.inputs["Shader"])
    nt.links.new(to_rgb.outputs["Color"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], mix.inputs[7])
    nt.links.new(mix.outputs[2], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])
    _materials[key] = m
    return m


def flat(name, rgb):
    """Unlit flat color (pupils, mouth interiors, highlights)."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")
    emit.inputs["Color"].default_value = (*lin(rgb), 1)
    nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])
    return m


def outline_material():
    if "Outline" in bpy.data.materials:
        return bpy.data.materials["Outline"]
    m = flat("Outline", (0.05, 0.03, 0.06))
    m.name = "Outline"
    m.use_backface_culling = True
    return m


def finish(obj, mat, outline=0.035, smooth=True):
    """Assign material, bake transforms, shade smooth and add an inverted-hull outline."""
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    bpy.context.view_layer.objects.active = obj
    for o in bpy.context.selected_objects:
        o.select_set(False)
    obj.select_set(True)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    if smooth and obj.type == "MESH":
        for p in obj.data.polygons:
            p.use_smooth = True
    if outline:
        obj.data.materials.append(outline_material())
        mod = obj.modifiers.new("outline", "SOLIDIFY")
        mod.thickness = outline
        mod.offset = 1.0
        mod.use_flip_normals = True
        mod.material_offset = 1
        mod.use_rim = False
    return obj


def sphere(loc, scale=(1, 1, 1), mat=None, outline=0.035, segments=48, rings=24, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segments, ring_count=rings, radius=1, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.scale = scale
    return finish(o, mat, outline)


def cylinder(loc, radius, depth, mat, rot=(0, 0, 0), scale=(1, 1, 1), outline=0.03, verts=48):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=depth, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.scale = scale
    bev = o.modifiers.new("bevel", "BEVEL")
    bev.width = min(radius, depth) * 0.25
    bev.segments = 3
    return finish(o, mat, outline)


def cone(loc, r1, r2, depth, mat, rot=(0, 0, 0), outline=0.02):
    bpy.ops.mesh.primitive_cone_add(vertices=32, radius1=r1, radius2=r2, depth=depth, location=loc, rotation=rot)
    return finish(bpy.context.active_object, mat, outline)


def torus(loc, major, minor, mat, rot=(0, 0, 0), scale=(1, 1, 1), outline=0.02):
    bpy.ops.mesh.primitive_torus_add(major_radius=major, minor_radius=minor, major_segments=64, minor_segments=16,
                                     location=loc, rotation=rot)
    o = bpy.context.active_object
    o.scale = scale
    return finish(o, mat, outline)


def cube(loc, scale, mat, rot=(0, 0, 0), bevel=0.3, outline=0.03):
    bpy.ops.mesh.primitive_cube_add(size=2, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.scale = scale
    if bevel:
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        b = o.modifiers.new("bevel", "BEVEL")
        b.width = bevel
        b.segments = 4
    return finish(o, mat, outline)


# ---------------------------------------------------------------------------
# Things drawn on the face: projected onto the head sphere (radius 1, centre origin)


def on_head(x, z, lift=0.0, r=1.0):
    y2 = r * r - x * x - z * z
    y = -math.sqrt(max(y2, 0.0))
    # Push outward along the normal.
    n = Vector((x, y, z)).normalized()
    return Vector((x, y, z)) + n * lift


def tube(points, radius, mat, lift=0.02):
    """A thick line following points (x, z) on the face."""
    curve = bpy.data.curves.new("line", "CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = radius
    curve.bevel_resolution = 4
    curve.use_fill_caps = True
    spline = curve.splines.new("POLY")
    spline.points.add(len(points) - 1)
    for i, (x, z) in enumerate(points):
        p = on_head(x, z, lift)
        spline.points[i].co = (p.x, p.y, p.z, 1)
    o = bpy.data.objects.new("line", curve)
    bpy.context.collection.objects.link(o)
    curve.materials.append(mat)
    return o


def patch(outline_pts, mat, lift=0.012, thickness=0.02, outline=0.018):
    """A filled shape (x, z) stuck onto the face: mouths, blush, etc."""
    mesh = bpy.data.meshes.new("patch")
    bm = bmesh.new()
    cx = sum(p[0] for p in outline_pts) / len(outline_pts)
    cz = sum(p[1] for p in outline_pts) / len(outline_pts)
    centre = bm.verts.new(on_head(cx, cz, lift))
    ring = [bm.verts.new(on_head(x, z, lift)) for x, z in outline_pts]
    for i in range(len(ring)):
        bm.faces.new((centre, ring[i], ring[(i + 1) % len(ring)]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    o = bpy.data.objects.new("patch", mesh)
    bpy.context.collection.objects.link(o)
    sol = o.modifiers.new("thick", "SOLIDIFY")
    sol.thickness = thickness
    finish(o, mat, outline, smooth=False)
    return o


def arc(cx, cz, w, h, n=16, start=0.0, end=math.pi):
    """Points of a half-ellipse: start..end radians, h>0 bulges up."""
    return [(cx + math.cos(start + (end - start) * i / (n - 1)) * w, cz + math.sin(start + (end - start) * i / (n - 1)) * h)
            for i in range(n)]


def ellipse(cx, cz, w, h, n=28):
    return [(cx + math.cos(2 * math.pi * i / n) * w, cz + math.sin(2 * math.pi * i / n) * h) for i in range(n)]


# ---------------------------------------------------------------------------
# Faces

DARK = (0.06, 0.04, 0.07)
MOUTH_IN = (0.42, 0.06, 0.12)
TONGUE = (0.93, 0.42, 0.48)
WHITE = (0.98, 0.98, 0.97)


def eyes(spec, expr):
    """Googly eyes with pupils and highlights; `spec` may hide them (sunglasses)."""
    if spec.get("hide_eyes"):
        return
    big = 1.25 if expr == "shock" else 1.0
    size = spec.get("eye_size", 0.24) * big
    look = {"neutral": (0, 0), "happy": (0, 0.02), "sad": (0, -0.06), "thinking": (-0.07, 0.08), "shock": (0, 0)}[expr]
    pupil = size * (0.38 if expr == "shock" else 0.52)
    for side in (-1, 1):
        x, z = side * 0.36, spec.get("eye_z", 0.12)
        c = on_head(x, z, 0.0)
        white = sphere(c, (size, size * 0.6, size * 1.1), toon("eye", WHITE, 0.85), outline=0.025)
        p = on_head(x + look[0], z + look[1], size * 0.55)
        sphere(p, (pupil, pupil * 0.5, pupil * 1.05), flat("pupil", DARK), outline=0)
        hl = on_head(x + look[0] - pupil * 0.35, z + look[1] + pupil * 0.4, size * 0.62)
        sphere(hl, (pupil * 0.3, pupil * 0.2, pupil * 0.3), flat("hl", WHITE), outline=0)
        if spec.get("lids") and expr in ("neutral", "thinking", "sad"):
            # Half-closed lids: a skin-coloured cap over the top of the eye.
            lid = sphere(c + Vector((0, -0.01, size * 0.25)), (size * 1.08, size * 0.66, size * 0.72), toon("lid", spec["skin"]), outline=0.022)
        if spec.get("lashes"):
            for k in (-1, 0, 1):
                base = on_head(x + k * size * 0.55 + side * size * 0.15, z + size * 1.05, 0.05)
                cone(base, 0.035, 0.0, 0.2, flat("lash", DARK), rot=(math.radians(-15), side * math.radians(25) + k * math.radians(18), 0), outline=0)


def brows(spec, expr):
    col = toon("brow", spec.get("brow", spec["hair"]))
    z = spec.get("eye_z", 0.12) + (0.36 if not spec.get("hide_eyes") else 0.36)
    tilt = {"neutral": 0.0, "happy": 0.03, "sad": -0.09, "thinking": 0.0, "shock": 0.0}[expr]
    lift = {"neutral": 0.0, "happy": 0.04, "sad": 0.0, "thinking": 0.0, "shock": 0.12}[expr]
    for side in (-1, 1):
        inner, outer = side * 0.17, side * 0.52
        zi = z + lift - tilt
        zo = z + lift + tilt
        if expr == "thinking" and side == 1:
            zi += 0.1
            zo += 0.14
        if spec.get("smug") and expr == "neutral" and side == 1:
            zi += 0.06
            zo += 0.08
        mid = ((inner + outer) / 2, (zi + zo) / 2 + 0.04)
        tube([(inner, zi), mid, (outer, zo)], spec.get("brow_w", 0.05), col, lift=spec.get("brow_lift", 0.04))


def mouth(spec, expr):
    z = spec.get("mouth_z", -0.42)
    line = flat("mouthline", DARK)
    kind = expr
    if expr == "neutral":
        kind = spec.get("neutral_mouth", "line")
    if kind == "line":
        tube([(-0.18, z), (0, z - 0.015), (0.18, z)], 0.035, line)
    elif kind == "smirk":
        tube([(-0.2, z - 0.02), (0.02, z - 0.03), (0.22, z + 0.06)], 0.035, line)
    elif kind == "happy":
        pts = [(x, z) for x, _ in arc(0, z, 0.32, 0.0, 2)]
        bottom = arc(0, z, 0.32, -0.26, 20, 0, math.pi)  # left->right along the bottom
        shape = [(0.32, z + 0.02)] + [(p[0], z - (z - p[1])) for p in bottom] + [(-0.32, z + 0.02)]
        shape = list(reversed(shape))
        patch(shape, flat("mouthin", MOUTH_IN))
        patch([(x * 0.85, zz) for x, zz in ellipse(0, z - 0.17, 0.15, 0.06)], flat("tongue", TONGUE), lift=0.028, outline=0)
        patch([(-0.27, z + 0.0), (0.27, z + 0.0), (0.25, z - 0.06), (-0.25, z - 0.06)], flat("teeth", WHITE), lift=0.03, outline=0)
        _ = pts
    elif kind == "sad":
        tube(arc(0, z - 0.1, 0.2, 0.09, 12), 0.035, line)
        # A single tear.
        tx, tz = 0.4, spec.get("eye_z", 0.12) - 0.28
        sphere(on_head(tx, tz, 0.04), (0.06, 0.045, 0.09), toon("tear", (0.45, 0.78, 1.0), 0.8), outline=0.015)
    elif kind == "thinking":
        patch(ellipse(0.14, z + 0.02, 0.07, 0.06), flat("mouthin", MOUTH_IN))
    elif kind == "shock":
        patch(ellipse(0, z - 0.06, 0.15, 0.2), flat("mouthin", MOUTH_IN))


def base_head(spec):
    skin = toon("skin", spec["skin"])
    sphere((0, 0, 0), (1, 1, 1), skin, outline=0.04, segments=64, rings=32)
    for side in (-1, 1):
        sphere((side * 0.98, 0.05, -0.05), (0.18, 0.12, 0.26), skin, outline=0.03)
    nose = spec.get("nose", (0.13, 0.12, 0.12))
    sphere(on_head(0, -0.12, 0.05), nose, toon("nose", spec.get("nose_col", spec["skin"]), 0.7), outline=0.025)
    if spec.get("blush"):
        for side in (-1, 1):
            patch(ellipse(side * 0.55, -0.25, 0.13, 0.07), flat("blush", spec["blush"]), outline=0)


def torso(color, scale=(1.18, 0.78, 0.9)):
    return sphere((0, 0.15, -1.5), scale, toon("torso", color), outline=0.04)


# ---------------------------------------------------------------------------
# The cast


def vince(expr):
    spec = dict(skin=(0.86, 0.6, 0.43), hair=(0.18, 0.1, 0.06), hide_eyes=True, neutral_mouth="smirk", smug=True, brow_lift=0.09)
    torso((0.98, 0.42, 0.66))
    # Open white collar points.
    for side in (-1, 1):
        cone((side * 0.32, -0.62, -0.88), 0.2, 0.0, 0.45, toon("collar", WHITE), rot=(math.radians(100), side * math.radians(35), 0))
    torus((0, -0.22, -0.95), 0.5, 0.05, toon("gold", (1.0, 0.78, 0.2), 0.7), rot=(math.radians(62), 0, 0), scale=(1, 1.1, 1))
    sphere((0, -0.7, -1.22), (0.13, 0.06, 0.13), toon("gold", (1.0, 0.78, 0.2), 0.7), outline=0.02)  # medallion
    base_head(spec)
    hair = toon("hair", spec["hair"])
    sphere((0, 0.3, 0.5), (1.04, 0.95, 0.68), hair, outline=0.035)
    sphere((0.05, -0.42, 0.9), (0.66, 0.46, 0.32), hair, outline=0.03, rot=(0, math.radians(-12), 0))  # pompadour
    # Aviators: two rounded lenses + gold frames.
    lens = toon("lens", (0.06, 0.08, 0.12), 0.85)
    gold = toon("gold", (1.0, 0.78, 0.2), 0.7)
    for side in (-1, 1):
        c = on_head(side * 0.36, 0.1, 0.05)
        cylinder(c, 0.23, 0.04, lens, rot=(math.radians(90), 0, side * math.radians(-18)), scale=(1.15, 1, 0.8), outline=0.045)
        tube([(side * 0.42, 0.2), (side * 0.3, 0.07)], 0.025, flat("glint", WHITE), lift=0.09)
    tube([(-0.13, 0.15), (0, 0.13), (0.13, 0.15)], 0.03, gold, lift=0.07)
    brows(spec, expr)
    mouth(spec, expr)
    if expr in ("neutral", "thinking"):
        # Toothpick at the corner of the mouth.
        p = on_head(0.24, -0.38, 0.02)
        cylinder(p + Vector((0.12, -0.05, -0.02)), 0.018, 0.34, toon("wood", (0.93, 0.8, 0.55)), rot=(0, math.radians(70), math.radians(-20)), outline=0.012)


def dolores(expr):
    spec = dict(skin=(0.99, 0.82, 0.74), hair=(0.74, 0.62, 0.95), brow=(0.6, 0.5, 0.8), eye_size=0.27, blush=(1.0, 0.6, 0.65))
    torso((0.18, 0.66, 0.66))
    # Pearl necklace.
    for i in range(15):
        a = math.radians(200 + i * (140 / 14))
        sphere((math.cos(a) * 0.62, -0.25 + math.sin(a) * 0.35 * 0.0 - 0.32, -0.95 + math.sin(a) * 0.1 + 0.05), (0.07, 0.07, 0.07),
               toon("pearl", (0.98, 0.95, 0.9), 0.8), outline=0.012, segments=16, rings=8)
    # Four-leaf clover pin.
    for k in range(4):
        a = math.radians(45 + 90 * k)
        sphere((0.62 + math.cos(a) * 0.07, -0.7, -1.32 + math.sin(a) * 0.07), (0.075, 0.04, 0.075), toon("clover", (0.3, 0.8, 0.3)), outline=0.012, segments=16, rings=8)
    base_head(spec)
    hair = toon("hair", spec["hair"])
    # A cloud of curls.
    for i in range(16):
        a = math.radians(i * 360 / 16)
        sphere((math.cos(a) * 0.86, 0.15 + math.sin(a) * 0.35, 0.55 + math.sin(a) * 0.18 + abs(math.cos(a)) * -0.15), (0.34, 0.34, 0.34), hair, outline=0.03, segments=24, rings=12)
    for i, (x, z) in enumerate([(-0.35, 0.95), (0.0, 1.05), (0.35, 0.95), (-0.15, 1.2), (0.2, 1.22)]):
        sphere((x, -0.05 + (i % 2) * 0.1, z), (0.36, 0.36, 0.36), hair, outline=0.03, segments=24, rings=12)
    eyes(spec, expr)
    # Big round red glasses.
    for side in (-1, 1):
        torus(on_head(side * 0.36, 0.12, 0.08), 0.3, 0.035, toon("frames", (0.9, 0.15, 0.2)), rot=(math.radians(90), 0, side * math.radians(-20)))
    tube([(-0.08, 0.16), (0.08, 0.16)], 0.03, toon("frames", (0.9, 0.15, 0.2)), lift=0.1)
    brows(spec, expr)
    mouth(spec, expr)


def kenji(expr):
    spec = dict(skin=(0.93, 0.74, 0.56), hair=(0.07, 0.07, 0.09), lids=True, eye_size=0.22)
    torso((0.25, 0.25, 0.3))
    torus((0, 0.35, -0.92), 0.72, 0.16, toon("hood", (0.2, 0.2, 0.25)), rot=(math.radians(70), 0, 0))  # hood
    for side in (-1, 1):
        cylinder((side * 0.25, -0.68, -1.35), 0.025, 0.5, toon("string", WHITE), outline=0.01)
    base_head(spec)
    hair = toon("hair", spec["hair"])
    sphere((0, 0.15, 0.32), (1.03, 1.0, 0.75), hair, outline=0.035)
    for i in range(7):
        a = math.radians(-60 + i * 20)
        cone((math.sin(a) * 0.75, 0.25 + math.cos(a) * 0.1, 0.95 - abs(math.sin(a)) * 0.2), 0.2, 0.0, 0.45, hair,
             rot=(math.radians(-15), math.sin(a) * 0.7, 0), outline=0.025)
    # Green dealer visor: band + brim.
    green = toon("visor", (0.15, 0.75, 0.42), 0.7)
    torus((0, 0.0, 0.5), 0.98, 0.07, green, rot=(math.radians(-8), 0, 0), scale=(1, 1, 1))
    cylinder((0, -1.0, 0.52), 0.6, 0.04, toon("visor_brim", (0.3, 0.9, 0.55), 0.75), rot=(math.radians(-18), 0, 0), scale=(1.2, 0.8, 1), outline=0.03)
    for side in (-1, 1):
        sphere((side * 1.02, -0.08, -0.05), (0.07, 0.07, 0.07), toon("bud", WHITE), outline=0.012, segments=16, rings=8)
    eyes(spec, expr)
    brows(spec, expr)
    mouth(spec, expr)


def tiff(expr):
    spec = dict(skin=(0.99, 0.79, 0.66), hair=(1.0, 0.84, 0.35), brow=(0.75, 0.55, 0.2), lashes=True, eye_size=0.26,
                blush=(1.0, 0.55, 0.7))
    torso((0.98, 0.3, 0.6))
    # Sash across the body.
    sash = cube((0.05, -0.72, -1.45), (0.2, 0.08, 0.95), toon("sash", WHITE, 0.8), rot=(0, math.radians(-38), 0), bevel=0.05, outline=0.025)
    _ = sash
    base_head(spec)
    hair = toon("hair", spec["hair"])
    sphere((0, 0.25, 0.2), (1.12, 1.05, 1.12), hair, outline=0.035)  # volume behind the head
    sphere((0, -0.2, 0.62), (0.95, 0.78, 0.48), hair, outline=0.03)   # fringe
    sphere((0.1, 0.6, 1.2), (0.4, 0.4, 0.55), hair, outline=0.03, rot=(math.radians(35), 0, 0))  # high ponytail
    for side in (-1, 1):
        sphere((side * 0.95, -0.2, -0.45), (0.25, 0.25, 0.55), hair, outline=0.03)
    # Tiara.
    gold = toon("gold", (1.0, 0.78, 0.2), 0.7)
    torus((0, -0.05, 0.92), 0.55, 0.035, gold, rot=(math.radians(-15), 0, 0))
    for k, x in enumerate((-0.32, 0, 0.32)):
        cone((x, -0.55, 1.12 + (0.1 if k == 1 else 0)), 0.09, 0.0, 0.28 if k == 1 else 0.2, gold, outline=0.015)
        sphere((x, -0.6, 1.02), (0.07, 0.05, 0.07), toon("gem", (1.0, 0.35, 0.7), 0.7), outline=0.012, segments=16, rings=8)
    eyes(spec, expr)
    brows(spec, expr)
    spec["mouth_z"] = -0.42
    mouth(spec, expr)


def marco(expr):
    spec = dict(skin=(0.9, 0.67, 0.5), hair=(0.1, 0.07, 0.07), lids=True, eye_size=0.22, neutral_mouth="smirk")
    torso(WHITE)
    red = toon("vest", (0.78, 0.1, 0.16), 0.65)
    for side in (-1, 1):
        sphere((side * 0.62, -0.05, -1.62), (0.62, 0.7, 0.88), red, outline=0.035)
    for k in range(3):
        sphere((0, -0.75, -1.32 - k * 0.22), (0.05, 0.03, 0.05), toon("button", (1.0, 0.85, 0.3)), outline=0.01, segments=12, rings=6)
    # Bow tie.
    black = toon("tie", (0.1, 0.08, 0.1), 0.8)
    for side in (-1, 1):
        cone((side * 0.17, -0.72, -0.95), 0.16, 0.02, 0.3, black, rot=(0, side * math.radians(90), 0), outline=0.02)
    sphere((0, -0.76, -0.95), (0.07, 0.05, 0.07), black, outline=0.015)
    base_head(spec)
    hair = toon("hair", spec["hair"])
    for side in (-1, 1):
        sphere((side * 0.32, 0.1, 0.55), (0.75, 0.95, 0.55), hair, outline=0.035, rot=(0, side * math.radians(-20), 0))
    eyes(spec, expr)
    brows(spec, expr)
    mouth(spec, expr)
    # Handlebar mustache with curly ends.
    pts = [(-0.05, -0.27)]
    for i in range(12):
        t = i / 11
        pts.append((-0.05 - t * 0.4, -0.27 - math.sin(t * math.pi) * 0.06 + t * t * 0.12))
    for side in (-1, 1):
        tube([(side * -x, z) if side == 1 else (x, z) for x, z in pts], 0.06, toon("stache", spec["hair"]), lift=0.06)
    # Little curls at the tips.
    for side in (-1, 1):
        sphere(on_head(side * 0.47, -0.12, 0.06), (0.07, 0.05, 0.07), toon("stache", spec["hair"]), outline=0.015)


CAST = {"vince": vince, "dolores": dolores, "kenji": kenji, "tiff": tiff, "marco": marco}

# ---------------------------------------------------------------------------
# Rendering


def setup_render(path, size):
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = size
    scene.render.resolution_y = size
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.filepath = path
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    try:
        scene.eevee.taa_render_samples = 16
    except AttributeError:
        pass
    world = bpy.data.worlds.new("w") if not scene.world else scene.world
    scene.world = world

    cam_data = bpy.data.cameras.new("cam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = 3.65
    cam = bpy.data.objects.new("cam", cam_data)
    cam.location = (0, -10, -0.1)
    cam.rotation_euler = (math.radians(90), 0, 0)
    bpy.context.collection.objects.link(cam)
    scene.camera = cam

    sun_data = bpy.data.lights.new("sun", "SUN")
    sun_data.energy = 4.0
    sun_data.use_shadow = False
    sun = bpy.data.objects.new("sun", sun_data)
    sun.rotation_euler = (math.radians(50), math.radians(-18), math.radians(-28))
    bpy.context.collection.objects.link(sun)


def render(name, expr, out_dir, size):
    reset_scene()
    _materials.clear()
    CAST[name](expr)
    # Turn the whole character a touch for some depth.
    root = bpy.data.objects.new("root", None)
    bpy.context.collection.objects.link(root)
    for o in list(bpy.context.collection.objects):
        if o is not root:
            o.parent = root
    root.rotation_euler = (0, 0, math.radians(-12))
    path = os.path.join(out_dir, f"{name}_{expr}.png")
    setup_render(path, size)
    bpy.ops.render.render(write_still=True)
    print(f"rendered {path}")


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--only", default=",".join(CAST))
    ap.add_argument("--expr", default=",".join(EXPRESSIONS))
    ap.add_argument("--size", type=int, default=512)
    args = ap.parse_args(argv)
    os.makedirs(args.out, exist_ok=True)
    for name in args.only.split(","):
        for expr in args.expr.split(","):
            render(name, expr, args.out, args.size)


main()
