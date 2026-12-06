# HomeScan 3D

A browser app for your iPhone LiDAR scans. Load a scan of your house and you can:

- **See it in 3D** – orbit, zoom, and slice off the ceiling "dollhouse" style.
- **Get the floor area** in m² and sq ft, automatically. Pick the floor level if the house has more than one.
- **Measure a single room** by tapping its corners on the floor.
- **Walk around it like Minecraft** – WASD + mouse, jump, sprint, fly. Walls and floors are solid. On a phone you get a joystick and drag-to-look.

Everything runs in your browser. Your scan is never uploaded anywhere.

## Why you scan in a separate app

Safari on iPhone cannot read the LiDAR sensor from a web page (WebXR depth/mesh APIs are not available there).
So the flow is **scan in an iPhone app → export a 3D file → open it here**.

1. Scan each room in any LiDAR app, e.g. **Polycam**, **Scaniverse**, **3d Scanner App**, or a RoomPlan app such as **Canvas** / **Magicplan**.
   Walk slowly, overlap your passes, and scan the floor edges where they meet the walls.
2. Export as **`.glb`** (best), **`.obj`** (select the `.obj` + `.mtl` + texture images together), **`.ply`**, or `.usdz` (best effort).
3. Tap **Open scan** in the app and pick the file.

## Run it

It's a static site – no build step.

```bash
python3 -m http.server 8000      # then open http://localhost:8000
```

To use it from your phone, host the folder anywhere that serves static files over HTTPS (GitHub Pages, Netlify, Cloudflare Pages…) and open that URL in Safari. Use "Open scan" to pick the file from the Files app.

## How the floor area is calculated

1. Every surface facing up (within ~37° of vertical) is bucketed by height; big peaks are floors, small ones are tables and shelves.
2. For the chosen floor, those triangles are painted onto a 5 cm grid (so overlapping scan triangles are not double counted).
3. **Scanned only** = painted cells. **Gaps filled** (the headline number) also counts holes completely surrounded by floor, e.g. the patch hidden under a table or sofa.

Notes: wall thickness is not included; floor hidden under furniture that touches a wall can't be recovered; a scan with big holes will under-count. Use the green overlay to check what was counted. If the scan looks sideways/upside-down or the size is off, open **Scan looks wrong?** and fix units / up direction.

## Files

| | |
|---|---|
| `index.html`, `style.css` | UI |
| `js/main.js` | scene, UI wiring, orbit/walk modes, measure tool, minimap |
| `js/floor.js` | floor detection and area maths (pure, no three.js) |
| `js/walk.js` | first-person movement and capsule-vs-mesh collision (BVH) |
| `js/loader.js` | GLB / OBJ / PLY / USDZ loading |
| `js/demo.js` | built-in demo house (71.4 m²) |
| `vendor/` | three.js r187 and three-mesh-bvh (MIT) – bundled so it works offline |
