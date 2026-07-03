;; nystagmus.wat — Vestibular physics engine for BPPV screening
;; Semi-implicit Euler integrator for otolith + 3 semicircular canals.
;;
;; State in linear memory at fixed offsets:
;;   OFF.MAGIC (0): 4 bytes "NYST"
;;   OFF.TIME (4): f32 sim time (s)
;;   OFF.OTO_X (8): f32 otolith displacement
;;   OFF.OTO_V (12): f32 otolith velocity
;;   OFF.CANALS (16): 3 canals × (x, v, cup) = 9 f32 = 36 bytes
;;
;; Exports: memory, init(), reset(), step(ax, ay, dt)

(module
  (memory (export "memory") 1)

  ;; Memory offsets (must match JS OFFSETS)
  (global $OFF_MAGIC i32 (i32.const 0))
  (global $OFF_TIME i32 (i32.const 4))
  (global $OFF_OTO_X i32 (i32.const 8))
  (global $OFF_OTO_V i32 (i32.const 12))
  (global $OFF_CANALS i32 (i32.const 16))

  ;; Physics parameters (overdamped vestibular model)
  (global $oto_k f32 (f32.const 5))
  (global $oto_c f32 (f32.const 1.0))
  (global $oto_m f32 (f32.const 0.01))
  (global $canal_k f32 (f32.const 3))
  (global $canal_c f32 (f32.const 0.8))
  (global $canal_m f32 (f32.const 0.01))
  (global $lateral_gain f32 (f32.const 0.12))
  (global $anterior_gain f32 (f32.const 0.15))
  (global $posterior_gain f32 (f32.const 0.10))
  (global $cup_tau f32 (f32.const 0.5))

  ;; init(): zero 256 bytes + write magic "NYST"
  (func (export "init")
    (local $i i32)
    (local.set $i (i32.const 0))
    (loop $loop
      ;; store 0.0 at address i*4
      (f32.store (i32.shl (local.get $i) (i32.const 2)) (f32.const 0))
      ;; i++
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      ;; if i < 64 continue
      (br_if $loop (i32.lt_u (local.get $i) (i32.const 64)))
    )
    ;; Write magic "NYST"
    (i32.store8 offset=0 (i32.const 0) (i32.const 78))  ;; 'N'
    (i32.store8 offset=1 (i32.const 0) (i32.const 89))  ;; 'Y'
    (i32.store8 offset=2 (i32.const 0) (i32.const 83))  ;; 'S'
    (i32.store8 offset=3 (i32.const 0) (i32.const 84))  ;; 'T'
  )

  ;; reset(): zero time, otolith, and canal state
  (func (export "reset")
    (f32.store offset=4 (i32.const 0) (f32.const 0))   ;; TIME
    (f32.store offset=8 (i32.const 0) (f32.const 0))   ;; OTO_X
    (f32.store offset=12 (i32.const 0) (f32.const 0))  ;; OTO_V
    ;; Zero 9 canal floats (3 canals × 3 values)
    (f32.store offset=16 (i32.const 0) (f32.const 0))
    (f32.store offset=20 (i32.const 0) (f32.const 0))
    (f32.store offset=24 (i32.const 0) (f32.const 0))
    (f32.store offset=28 (i32.const 0) (f32.const 0))
    (f32.store offset=32 (i32.const 0) (f32.const 0))
    (f32.store offset=36 (i32.const 0) (f32.const 0))
    (f32.store offset=40 (i32.const 0) (f32.const 0))
    (f32.store offset=44 (i32.const 0) (f32.const 0))
    (f32.store offset=48 (i32.const 0) (f32.const 0))
  )

  ;; step(ax:f32, ay:f32, dt:f32) — advance physics one timestep
  ;; Integrates otolith + 3 canals with symplectic Euler.
  (func (export "step") (param $ax f32) (param $ay f32) (param $dt f32)
    (local $base i32)
    (local $i i32)
    (local $invMo f32)
    (local $invMc f32)
    (local $invTau f32)
    (local $aeff f32)
    (local $dv f32)
    (local $gain f32)
    (local $x f32)
    (local $v f32)
    (local $cup f32)

    ;; Precompute constants
    (local.set $invMo (f32.div (f32.const 1) (global.get $oto_m)))
    (local.set $invMc (f32.div (f32.const 1) (global.get $canal_m)))
    (local.set $invTau (f32.mul (local.get $dt) (f32.div (f32.const 1) (global.get $cup_tau))))

    ;; aeff = ay + 0.35 * ax (otolith sees combined accel)
    (local.set $aeff (f32.add (local.get $ay) (f32.mul (local.get $ax) (f32.const 0.35))))

    ;; ---- Otolith integration ----
    ;; dv = (aeff - k*x - c*v) * invMo * dt
    (local.set $dv
      (f32.mul
        (f32.mul
          (f32.add
            (f32.add
              (local.get $aeff)
              (f32.neg (f32.mul (f32.load offset=8 (i32.const 0)) (global.get $oto_k)))
            )
            (f32.neg (f32.mul (f32.load offset=12 (i32.const 0)) (global.get $oto_c)))
          )
          (local.get $invMo)
        )
        (local.get $dt)
      )
    )
    ;; v += dv ; store
    (f32.store offset=12 (i32.const 0)
      (f32.add (f32.load offset=12 (i32.const 0)) (local.get $dv))
    )
    ;; x += v*dt ; store
    (f32.store offset=8 (i32.const 0)
      (f32.add
        (f32.load offset=8 (i32.const 0))
        (f32.mul (f32.load offset=12 (i32.const 0)) (local.get $dt))
      )
    )
    ;; time += dt
    (f32.store offset=4 (i32.const 0)
      (f32.add (f32.load offset=4 (i32.const 0)) (local.get $dt))
    )

    ;; ---- Canals loop i = 0..2 ----
    (local.set $i (i32.const 0))
    (loop $canal_loop
      ;; base = CANALS + i * 12
      (local.set $base
        (i32.add
          (i32.add (i32.shl (local.get $i) (i32.const 3)) (i32.shl (local.get $i) (i32.const 2)))
          (global.get $OFF_CANALS)
        )
      )

      ;; gain = select(i==0, lateral, select(i==1, anterior, posterior))
      (local.set $gain
        (select
          (global.get $lateral_gain)
          (select
            (global.get $anterior_gain)
            (global.get $posterior_gain)
            (i32.eq (local.get $i) (i32.const 1))
          )
          (i32.eq (local.get $i) (i32.const 0))
        )
      )

      ;; Load x, v, cup from base+0, +4, +8
      (local.set $x (f32.load offset=0 (local.get $base)))
      (local.set $v (f32.load offset=4 (local.get $base)))
      (local.set $cup (f32.load offset=8 (local.get $base)))

      ;; dv = (gain*ay - k*x - c*v) * invMc * dt
      (local.set $dv
        (f32.mul
          (f32.mul
            (f32.add
              (f32.add
                (f32.mul (local.get $gain) (local.get $ay))
                (f32.neg (f32.mul (local.get $x) (global.get $canal_k)))
              )
              (f32.neg (f32.mul (local.get $v) (global.get $canal_c)))
            )
            (local.get $invMc)
          )
          (local.get $dt)
        )
      )

      ;; v += dv ; store at base+4
      (f32.store offset=4 (local.get $base)
        (f32.add (local.get $v) (local.get $dv))
      )
      ;; x += v*dt ; store at base+0
      (f32.store offset=0 (local.get $base)
        (f32.add (local.get $x) (f32.mul (local.get $v) (local.get $dt)))
      )
      ;; cup += (x - cup) * invTau ; store at base+8
      (f32.store offset=8 (local.get $base)
        (f32.add
          (local.get $cup)
          (f32.mul (f32.sub (local.get $x) (local.get $cup)) (local.get $invTau))
        )
      )

      ;; i++ ; if i < 3 continue
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $canal_loop (i32.lt_u (local.get $i) (i32.const 3)))
    )
  )
)
