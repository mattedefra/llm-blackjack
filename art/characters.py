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
    look = {"neutral": (0, 0), "happy": (0, 0.02), "sad": (0, -0.07), "thinking": (-0.08, 0.09), "shock": (0, 0)}[expr]
    pupil = size * (0.26 if expr == "shock" else 0.52)
    lid_col = toon("lid", spec["skin"])
    if expr == "happy" and not spec.get("open_happy"):
        # Squeezed-shut smiling eyes: thick upward arcs.
        for side in (-1, 1):
            x, z = side * 0.36, spec.get("eye_z", 0.12)
            tube(arc(x, z - 0.06, size * 0.8, size * 0.75, 14), 0.05, flat("eyeline", DARK), lift=0.03)
            if spec.get("lashes"):
                cone(on_head(x + side * size * 0.85, z + 0.02, 0.05), 0.035, 0.0, 0.2, flat("lash", DARK), rot=(0, side * math.radians(70), 0), outline=0)
        return
    for side in (-1, 1):
        x, z = side * 0.36, spec.get("eye_z", 0.12)
        c = on_head(x, z, 0.0)
        sphere(c, (size, size * 0.6, size * 1.1), toon("eye", WHITE, 0.85), outline=0.025)
        p = on_head(x + look[0], z + look[1], size * 0.55)
        sphere(p, (pupil, pupil * 0.5, pupil * 1.05), flat("pupil", DARK), outline=0)
        hl = on_head(x + look[0] - pupil * 0.35, z + look[1] + pupil * 0.4, size * 0.62)
        sphere(hl, (pupil * 0.3, pupil * 0.2, pupil * 0.3), flat("hl", WHITE), outline=0)
        if expr == "sad":
            # Heavy lids drooping towards the outside corner.
            sphere(c + Vector((0, -0.02, size * 0.42)), (size * 1.12, size * 0.68, size * 0.62), lid_col, outline=0.022,
                   rot=(0, side * math.radians(22), 0))
        elif spec.get("lids") and expr in ("neutral", "thinking"):
            # Half-closed lids: a skin-coloured cap over the top of the eye.
            sphere(c + Vector((0, -0.01, size * 0.25)), (size * 1.08, size * 0.66, size * 0.72), lid_col, outline=0.022)
        if spec.get("lashes"):
            lz = z + size * (0.62 if expr == "sad" else 1.05)
            for k in (-1, 0, 1):
                base = on_head(x + k * size * 0.55 + side * size * 0.15, lz, 0.05)
                cone(base, 0.035, 0.0, 0.2, flat("lash", DARK), rot=(math.radians(-15), side * math.radians(25) + k * math.radians(18), 0), outline=0)


def brows(spec, expr):
    col = toon("brow", spec.get("brow", spec["hair"]))
    z = spec.get("eye_z", 0.12) + 0.36 + spec.get("brow_z", 0.0)
    tilt = {"neutral": 0.0, "happy": 0.04, "sad": -0.17, "thinking": 0.0, "shock": 0.0}[expr]
    lift = {"neutral": 0.0, "happy": 0.06, "sad": 0.02, "thinking": -0.02, "shock": 0.2}[expr]
    arch = {"neutral": 0.04, "happy": 0.09, "sad": 0.02, "thinking": 0.03, "shock": 0.1}[expr]
    for side in (-1, 1):
        inner, outer = side * 0.15, side * 0.54
        zi = z + lift - tilt
        zo = z + lift + tilt
        if expr == "thinking":
            if side == 1:
                zi += 0.2
                zo += 0.26
            else:
                zi -= 0.04
        if spec.get("smug") and expr == "neutral" and side == 1:
            zi += 0.08
            zo += 0.11
        mid = ((inner + outer) / 2, (zi + zo) / 2 + arch)
        tube([(inner, zi), mid, (outer, zo)], spec.get("brow_w", 0.075), col, lift=spec.get("brow_lift", 0.04))


TEAR = (0.45, 0.78, 1.0)


def mouth(spec, expr):
    z = spec.get("mouth_z", -0.42)
    line = flat("mouthline", DARK)
    kind = expr
    if expr == "neutral":
        kind = spec.get("neutral_mouth", "line")
    if kind == "line":
        tube([(-0.18, z), (0, z - 0.015), (0.18, z)], 0.038, line)
    elif kind == "smirk":
        tube([(-0.2, z - 0.02), (0.02, z - 0.03), (0.22, z + 0.07)], 0.038, line)
    elif kind == "happy":
        bottom = arc(0, z, 0.34, -0.28, 20, 0, math.pi)
        shape = list(reversed([(0.34, z + 0.03)] + bottom + [(-0.34, z + 0.03)]))
        patch(shape, flat("mouthin", MOUTH_IN))
        patch([(x * 0.85, zz) for x, zz in ellipse(0, z - 0.18, 0.15, 0.06)], flat("tongue", TONGUE), lift=0.028, outline=0)
        patch([(-0.29, z + 0.01), (0.29, z + 0.01), (0.26, z - 0.06), (-0.26, z - 0.06)], flat("teeth", WHITE), lift=0.03, outline=0)
    elif kind == "sad":
        tube(arc(0, z - 0.13, 0.27, 0.12, 14), 0.04, line)
        # A fat tear rolling down the cheek.
        tx, tz = 0.42, spec.get("eye_z", 0.12) - 0.3
        sphere(on_head(tx, tz, 0.05), (0.09, 0.06, 0.12), toon("tear", TEAR, 0.8), outline=0.018)
        cone(on_head(tx, tz + 0.13, 0.05), 0.075, 0.0, 0.14, toon("tear", TEAR, 0.8), outline=0.015)
    elif kind == "thinking":
        # Lopsided pursed mouth pushed to one side.
        tube([(-0.12, z - 0.03), (0.04, z - 0.01), (0.2, z + 0.04)], 0.036, line)
    elif kind == "shock":
        patch(ellipse(0, z - 0.07, 0.16, 0.22), flat("mouthin", MOUTH_IN))
        patch(ellipse(0, z - 0.2, 0.09, 0.05), flat("tongue", TONGUE), lift=0.026, outline=0)


def sweat(spec):
    """A worried sweat drop at the temple (shock)."""
    x, z = -0.7, 0.42
    sphere(on_head(x, z, 0.06), (0.08, 0.05, 0.1), toon("tear", TEAR, 0.8), outline=0.018)
    cone(on_head(x, z + 0.11, 0.06), 0.068, 0.0, 0.12, toon("tear", TEAR, 0.8), outline=0.015)


def base_head(spec):
    skin = toon("skin", spec["skin"])
    sphere((0, 0, 0), (1, 1, 1), skin, outline=0.04, segments=64, rings=32)
    if spec.get("jaw"):
        # Extra chin/jaw volume behind the face changes the head silhouette.
        loc, scale = spec["jaw"]
        sphere(loc, scale, skin, outline=0.04, segments=48, rings=24)
    for side in (-1, 1):
        sphere((side * 0.98, 0.05, -0.05), (0.18, 0.12, 0.26), skin, outline=0.03)
    nose = spec.get("nose", (0.13, 0.12, 0.12))
    sphere(on_head(0, -0.12, 0.05), nose, toon("nose", spec.get("nose_col", spec["skin"]), 0.7), outline=0.025)
    if spec.get("blush"):
        for side in (-1, 1):
            patch(ellipse(side * 0.55, -0.25, 0.13, 0.07), flat("blush", spec["blush"]), outline=0)


def torso(color, skin, shoulder=1.0):
    """Neck, a broad chest and rounded shoulders so the bust reads as a person, not a snowman."""
    shirt = toon("torso", color)
    cylinder((0, 0.12, -1.05), 0.3, 0.5, toon("skin", skin), outline=0.035)
    sphere((0, 0.2, -1.95), (1.25 * shoulder, 0.8, 0.95), shirt, outline=0.04)
    for side in (-1, 1):
        sphere((side * 0.98 * shoulder, 0.22, -1.62), (0.52, 0.55, 0.5), shirt, outline=0.04)
    return shirt


def chin_hand(skin, sleeve):
    """Thinking pose: fist under the chin with the forearm coming up from below."""
    s = toon("skin", skin)
    wrist, elbow = Vector((0.4, -1.0, -1.18)), Vector((0.78, -0.95, -2.25))
    d = wrist - elbow
    rot = d.to_track_quat("Z", "Y").to_euler()
    # A chunky sleeve (same colour as the shirt) so it reads as an arm, not a stick.
    cylinder((wrist + elbow) / 2, 0.27, d.length, toon("torso", sleeve), rot=tuple(rot), outline=0.03)
    torus(wrist + d.normalized() * -0.04, 0.2, 0.06, toon("cuff", WHITE, 0.8), rot=tuple(rot), outline=0.015)
    sphere((0.34, -1.02, -0.98), (0.27, 0.22, 0.24), s, outline=0.03)
    # Index finger curled along the jaw.
    cylinder((0.16, -1.02, -0.8), 0.065, 0.26, s, rot=(0, math.radians(55), 0), outline=0.022)


# ---------------------------------------------------------------------------
# The cast


GOLD = (1.0, 0.78, 0.2)


def shape_head(first, scale):
    """Squash/stretch the head and everything on it (objects created from `first` on) around the origin.
    All rotations are baked into the meshes, so a per-axis scale stays exact."""
    sx, sy, sz = scale
    for o in list(bpy.context.collection.objects)[first:]:
        o.location = (o.location.x * sx, o.location.y * sy, o.location.z * sz)
        o.scale = (o.scale.x * sx, o.scale.y * sy, o.scale.z * sz)


def mark():
    return len(bpy.context.collection.objects)


def extras(spec, expr, shirt):
    """Pose and props shared by everyone: hand on chin when thinking, sweat when shocked."""
    if expr == "thinking":
        chin_hand(spec["skin"], spec.get("sleeve", shirt))
    if expr == "shock":
        sweat(spec)


def aviator_lens(side, cx=0.37, cz=0.1, w=0.27, top=0.17, bottom=0.27, n=32):
    """Teardrop lens outline: flat-ish top, belly sagging towards the nose."""
    pts = []
    for i in range(n):
        t = 2 * math.pi * i / n
        st = math.sin(t)
        x = math.cos(t) * w
        if st >= 0:
            z = top * (st ** 0.6)
        else:
            z = bottom * st
            x -= side * 0.08 * (-st) * (1 - math.cos(t) * side) * 0.5
        pts.append((side * 0 + cx * side + x, cz + z))
    return pts


def vince(expr):
    shirt = (0.98, 0.42, 0.66)
    spec = dict(head=(1.07, 1.0, 0.96), skin=(0.86, 0.6, 0.43), hair=(0.2, 0.11, 0.06), hide_eyes=True, neutral_mouth="smirk", smug=True,
                brow_lift=0.19, brow_z=-0.06, brow_w=0.095, jaw=((0, 0.08, -0.4), (0.97, 0.85, 0.7)))
    torso(shirt, spec["skin"], shoulder=1.08)
    gold = toon("gold", GOLD, 0.7)
    # Open white collar points either side of the neck.
    for side in (-1, 1):
        cone((side * 0.3, -0.42, -1.18), 0.2, 0.0, 0.5, toon("collar", WHITE), rot=(math.radians(100), side * math.radians(40), 0))
    # Gold chain and medallion on the bare chest.
    torus((0, -0.05, -1.25), 0.36, 0.04, gold, rot=(math.radians(55), 0, 0), scale=(1, 1.15, 1))
    sphere((0, -0.6, -1.55), (0.14, 0.06, 0.14), gold, outline=0.02)
    head_start = mark()
    base_head(spec)
    hair = toon("hair", spec["hair"])
    sphere((0, 0.3, 0.45), (1.05, 0.95, 0.72), hair, outline=0.035)
    sphere((0.08, -0.48, 0.98), (0.74, 0.52, 0.4), hair, outline=0.03, rot=(0, math.radians(-12), 0))  # pompadour
    sphere((-0.18, -0.6, 1.05), (0.4, 0.3, 0.26), hair, outline=0.025, rot=(0, math.radians(20), 0))   # quiff curl
    # Aviators: teardrop lenses in gold wire frames.
    lens = flat("lens", (0.13, 0.17, 0.26))
    shine = flat("lens_shine", (0.33, 0.45, 0.62))
    for side in (-1, 1):
        pts = aviator_lens(side)
        patch(pts, lens, lift=0.07, thickness=0.03, outline=0)
        # Sky reflection across the top of the lens.
        patch([(x, z) for x, z in pts if z > 0.13] + [(side * 0.37 + side * 0.18, 0.12), (side * 0.37 - side * 0.2, 0.14)], shine, lift=0.085, thickness=0.01, outline=0)
        tube(pts + [pts[0]], 0.028, gold, lift=0.09)
        tube([(side * 0.52, 0.2), (side * 0.4, 0.06)], 0.022, flat("glint", WHITE), lift=0.11)
        tube([(side * 0.64, 0.2), (side * 0.8, 0.18)], 0.025, gold, lift=0.04)  # temple arm
    tube([(-0.12, 0.22), (0, 0.24), (0.12, 0.22)], 0.028, gold, lift=0.09)  # bridge
    brows(spec, expr)
    mouth(spec, expr)
    if expr in ("neutral", "thinking"):
        # Toothpick at the corner of the mouth.
        p = on_head(0.24, -0.38, 0.02)
        cylinder(p + Vector((0.12, -0.05, -0.02)), 0.018, 0.34, toon("wood", (0.93, 0.8, 0.55)), rot=(0, math.radians(70), math.radians(-20)), outline=0.012)
    shape_head(head_start, spec.get('head', (1, 1, 1)))
    extras(spec, expr, shirt)


def dolores(expr):
    shirt = (0.18, 0.66, 0.66)
    spec = dict(head=(1.04, 1.0, 0.97), skin=(0.99, 0.82, 0.74), hair=(0.74, 0.62, 0.95), brow=(0.55, 0.42, 0.78), eye_size=0.27, blush=(1.0, 0.6, 0.65),
                brow_z=0.11, brow_lift=0.1, jaw=((0, -0.28, -0.74), (0.62, 0.56, 0.38)))
    torso(shirt, spec["skin"], shoulder=0.95)
    # Pearl necklace round the base of the neck.
    for i in range(17):
        a = math.radians(190 + i * (160 / 16))
        sphere((math.cos(a) * 0.5, 0.1 + math.sin(a) * 0.52, -1.1 + math.sin(a) * 0.12), (0.075, 0.075, 0.075),
               toon("pearl", (0.98, 0.95, 0.9), 0.8), outline=0.012, segments=16, rings=8)
    # Four-leaf clover pin.
    for k in range(4):
        a = math.radians(45 + 90 * k)
        sphere((0.6 + math.cos(a) * 0.11, -0.6, -1.6 + math.sin(a) * 0.11), (0.11, 0.05, 0.11), toon("clover", (0.3, 0.8, 0.3)), outline=0.014, segments=16, rings=8)
    cylinder((0.66, -0.58, -1.78), 0.025, 0.18, toon("clover", (0.3, 0.8, 0.3)), rot=(0, math.radians(20), 0), outline=0.01)
    head_start = mark()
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
    frames = toon("frames", (0.9, 0.15, 0.2))
    for side in (-1, 1):
        torus(on_head(side * 0.36, 0.12, 0.08), 0.3, 0.035, frames, rot=(math.radians(90), 0, side * math.radians(-20)))
    tube([(-0.08, 0.16), (0.08, 0.16)], 0.03, frames, lift=0.1)
    brows(spec, expr)
    mouth(spec, expr)
    shape_head(head_start, spec.get('head', (1, 1, 1)))
    extras(spec, expr, shirt)


def kenji(expr):
    shirt = (0.3, 0.3, 0.37)
    spec = dict(head=(0.93, 1.0, 1.07), skin=(0.93, 0.74, 0.56), hair=(0.07, 0.07, 0.09), lids=True, eye_size=0.22, brow_w=0.085,
                jaw=((0, 0.05, -0.36), (0.86, 0.86, 0.76)))
    torso(shirt, spec["skin"])
    hood = toon("hood", (0.42, 0.42, 0.52))
    torus((0, 0.3, -1.12), 0.66, 0.2, hood, rot=(math.radians(68), 0, 0))
    for side in (-1, 1):
        cylinder((side * 0.24, -0.5, -1.55), 0.028, 0.55, toon("string", WHITE), outline=0.012)
        sphere((side * 0.24, -0.52, -1.84), (0.05, 0.05, 0.06), toon("string", WHITE), outline=0.01, segments=12, rings=6)
    head_start = mark()
    base_head(spec)
    hair = toon("hair", spec["hair"])
    sphere((0, 0.15, 0.32), (1.03, 1.0, 0.75), hair, outline=0.035)
    for i in range(7):
        a = math.radians(-60 + i * 20)
        cone((math.sin(a) * 0.75, 0.25 + math.cos(a) * 0.1, 0.95 - abs(math.sin(a)) * 0.2), 0.2, 0.0, 0.45, hair,
             rot=(math.radians(-15), math.sin(a) * 0.7, 0), outline=0.025)
    # Green dealer visor: headband plus a brim angled down towards the camera.
    green = toon("visor", (0.12, 0.62, 0.36), 0.7)
    torus((0, 0.0, 0.58), 0.99, 0.08, green, rot=(math.radians(-8), 0, 0))
    cylinder((0, -1.05, 0.64), 0.62, 0.03, toon("visor_brim", (0.32, 0.88, 0.56), 0.72), rot=(math.radians(-24), 0, 0),
             scale=(1.3, 0.5, 1), outline=0.03)
    # The brim's shadow falling across the forehead.
    patch(ellipse(0, 0.5, 0.66, 0.09), flat("visor_shadow", (0.78, 0.6, 0.45)), lift=0.012, thickness=0.01, outline=0)
    for side in (-1, 1):
        sphere((side * 1.02, -0.08, -0.05), (0.07, 0.07, 0.07), toon("bud", WHITE), outline=0.012, segments=16, rings=8)
    eyes(spec, expr)
    brows(spec, expr)
    mouth(spec, expr)
    shape_head(head_start, spec.get('head', (1, 1, 1)))
    extras(spec, expr, shirt)


def tiff(expr):
    shirt = (0.98, 0.3, 0.6)
    spec = dict(head=(0.96, 0.96, 0.96), skin=(0.99, 0.79, 0.66), hair=(1.0, 0.84, 0.35), brow=(0.72, 0.5, 0.18), lashes=True, eye_size=0.26,
                blush=(1.0, 0.55, 0.7), brow_lift=0.06)
    torso(shirt, spec["skin"], shoulder=0.92)
    # Sash across the body.
    cube((0.05, -0.62, -1.7), (0.2, 0.08, 0.95), toon("sash", WHITE, 0.8), rot=(0, math.radians(-38), 0), bevel=0.05, outline=0.025)
    head_start = mark()
    base_head(spec)
    hair = toon("hair", spec["hair"])
    sphere((0, 0.25, 0.2), (1.12, 1.05, 1.12), hair, outline=0.035)  # volume behind the head
    sphere((0, -0.2, 0.62), (0.95, 0.78, 0.48), hair, outline=0.03)   # fringe
    sphere((0.1, 0.6, 1.2), (0.4, 0.4, 0.55), hair, outline=0.03, rot=(math.radians(35), 0, 0))  # high ponytail
    for side in (-1, 1):
        sphere((side * 0.86, -0.22, -0.42), (0.22, 0.24, 0.5), hair, outline=0.03)
    # Tiara with big pink gems.
    gold = toon("gold", GOLD, 0.7)
    torus((0, -0.05, 0.92), 0.55, 0.035, gold, rot=(math.radians(-15), 0, 0))
    for k, x in enumerate((-0.32, 0, 0.32)):
        cone((x, -0.55, 1.12 + (0.1 if k == 1 else 0)), 0.1, 0.0, 0.3 if k == 1 else 0.22, gold, outline=0.015)
        g = 1.25 if k == 1 else 1.0
        sphere((x, -0.64, 1.02), (0.12 * g, 0.07, 0.12 * g), toon("gem", (1.0, 0.35, 0.7), 0.7), outline=0.014, segments=16, rings=8)
    eyes(spec, expr)
    brows(spec, expr)
    mouth(spec, expr)
    shape_head(head_start, spec.get('head', (1, 1, 1)))
    extras(spec, expr, shirt)


def marco(expr):
    spec = dict(head=(0.95, 1.0, 1.05), skin=(0.9, 0.67, 0.5), hair=(0.1, 0.07, 0.07), lids=True, eye_size=0.22, neutral_mouth="smirk", brow_w=0.085,
                jaw=((0, -0.05, -0.55), (0.74, 0.8, 0.66)), sleeve=(0.78, 0.1, 0.16))
    torso(WHITE, spec["skin"], shoulder=1.05)
    red = toon("vest", (0.78, 0.1, 0.16), 0.65)
    for side in (-1, 1):
        sphere((side * 0.66, 0.0, -1.98), (0.72, 0.82, 0.95), red, outline=0.035)
        sphere((side * 1.03, 0.2, -1.62), (0.55, 0.57, 0.52), red, outline=0.04)  # jacket shoulders
    for k in range(3):
        sphere((0, -0.74, -1.5 - k * 0.2), (0.05, 0.03, 0.05), toon("button", (1.0, 0.85, 0.3)), outline=0.01, segments=12, rings=6)
    # Bow tie at the collar.
    black = toon("tie", (0.1, 0.08, 0.1), 0.8)
    for side in (-1, 1):
        cone((side * 0.2, -0.86, -1.3), 0.17, 0.02, 0.34, black, rot=(0, side * math.radians(90), 0), outline=0.02)
    sphere((0, -0.92, -1.3), (0.08, 0.05, 0.08), black, outline=0.015)
    head_start = mark()
    base_head(spec)
    hair = toon("hair", spec["hair"])
    # Slicked back with a side part and a glossy wave over the brow.
    sphere((0, 0.18, 0.46), (1.05, 0.98, 0.66), hair, outline=0.035)
    sphere((0.22, -0.5, 0.8), (0.62, 0.4, 0.3), hair, outline=0.03, rot=(0, math.radians(-14), 0))
    sphere((-0.42, -0.52, 0.74), (0.42, 0.32, 0.26), hair, outline=0.03, rot=(0, math.radians(18), 0))
    tube([(0.0, 0.86), (0.3, 0.9), (0.55, 0.78)], 0.022, flat("shine", (0.4, 0.33, 0.38)), lift=0.1)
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
    for side in (-1, 1):
        sphere(on_head(side * 0.47, -0.12, 0.06), (0.07, 0.05, 0.07), toon("stache", spec["hair"]), outline=0.015)
    shape_head(head_start, spec.get('head', (1, 1, 1)))
    extras(spec, expr, WHITE)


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
