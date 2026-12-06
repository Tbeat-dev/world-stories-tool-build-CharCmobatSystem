import * as THREE from 'three';
import type { CombatHitboxDef, CombatMoveDef } from './types';
import type { WeaponSockets } from './WeaponSockets';

interface GizmoEntry {
  hitboxId: string;
  mesh: THREE.Mesh;
  wire: THREE.LineSegments;
  fillMat: THREE.MeshBasicMaterial;
  wireMat: THREE.LineBasicMaterial;
}

/**
 * Renders live translucent 3D sphere/capsule hitbox gizmos attached directly to
 * character/weapon sockets and turns them bright red during [startTime, endTime].
 */
export class HitboxManager {
  private entries = new Map<string, GizmoEntry>();
  private visible = true;

  public setVisible(visible: boolean) {
    this.visible = visible;
    for (const entry of this.entries.values()) {
      entry.mesh.visible = visible;
    }
  }

  public syncMove(
    move: CombatMoveDef | null,
    sockets: WeaponSockets,
    currentTime: number,
    clipDuration: number
  ) {
    // Clear old entries if move changed or hitbox list changed
    const desiredIds = new Set(move?.hitboxes.map((h) => h.id) ?? []);
    for (const [id, entry] of this.entries.entries()) {
      if (!desiredIds.has(id)) {
        this.removeEntry(id, entry);
      }
    }

    if (!move) return;

    for (const hb of move.hitboxes) {
      const socketObj = sockets.getSocketObject(hb.socket);
      if (!socketObj) continue;

      let entry = this.entries.get(hb.id);
      if (!entry) {
        entry = this.createEntry(hb);
        this.entries.set(hb.id, entry);
      }

      if (entry.mesh.parent !== socketObj) {
        socketObj.add(entry.mesh);
      }

      this.updateGeometryIfNeeded(entry, hb);
      entry.mesh.position.set(hb.offset[0], hb.offset[1], hb.offset[2]);
      entry.mesh.visible = this.visible;

      const outOfRange =
        hb.startTime < 0 || hb.endTime > clipDuration + 1e-4 || hb.startTime >= hb.endTime;
      const isActive = currentTime >= hb.startTime && currentTime < hb.endTime;

      if (outOfRange) {
        entry.fillMat.color.setHex(0xf97316);
        entry.fillMat.opacity = 0.25;
        entry.wireMat.color.setHex(0xfacc15);
      } else if (isActive) {
        entry.fillMat.color.setHex(0xff1e2d);
        entry.fillMat.opacity = 0.44;
        entry.wireMat.color.setHex(0xff808a);
      } else {
        entry.fillMat.color.setHex(0x64748b);
        entry.fillMat.opacity = 0.14;
        entry.wireMat.color.setHex(0x94a3b8);
      }
    }
  }

  private createEntry(hb: CombatHitboxDef): GizmoEntry {
    const geo = this.buildGeometry(hb);
    const fillMat = new THREE.MeshBasicMaterial({
      color: 0x64748b,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, fillMat);
    mesh.userData = {
      is_combat_gizmo: true,
      shape: hb.shape,
      radius: hb.radius,
      length: hb.length,
    };

    const wireGeo = new THREE.EdgesGeometry(geo);
    const wireMat = new THREE.LineBasicMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.85,
    });
    const wire = new THREE.LineSegments(wireGeo, wireMat);
    mesh.add(wire);

    return {
      hitboxId: hb.id,
      mesh,
      wire,
      fillMat,
      wireMat,
    };
  }

  private buildGeometry(hb: CombatHitboxDef): THREE.BufferGeometry {
    const radius = Math.max(0.03, hb.radius);
    if (hb.shape === 'sphere') {
      return new THREE.SphereGeometry(radius, 14, 10);
    }
    const bodyLen = Math.max(0.02, hb.length - radius * 2);
    const cap = new THREE.CapsuleGeometry(radius, bodyLen, 6, 12);
    // Align capsule along Z-axis for weapon blade direction
    cap.rotateX(Math.PI / 2);
    return cap;
  }

  private updateGeometryIfNeeded(entry: GizmoEntry, hb: CombatHitboxDef) {
    const ud = entry.mesh.userData;
    if (
      ud.shape === hb.shape &&
      Math.abs(ud.radius - hb.radius) < 1e-4 &&
      Math.abs(ud.length - hb.length) < 1e-4
    ) {
      return;
    }

    const newGeo = this.buildGeometry(hb);
    const newWireGeo = new THREE.EdgesGeometry(newGeo);

    entry.mesh.geometry.dispose();
    entry.mesh.geometry = newGeo;
    entry.wire.geometry.dispose();
    entry.wire.geometry = newWireGeo;

    ud.shape = hb.shape;
    ud.radius = hb.radius;
    ud.length = hb.length;
  }

  private removeEntry(id: string, entry: GizmoEntry) {
    if (entry.mesh.parent) entry.mesh.parent.remove(entry.mesh);
    entry.mesh.geometry.dispose();
    entry.wire.geometry.dispose();
    entry.fillMat.dispose();
    entry.wireMat.dispose();
    this.entries.delete(id);
  }

  public dispose() {
    for (const [id, entry] of this.entries.entries()) {
      this.removeEntry(id, entry);
    }
  }
}
