# SPICE3 / Analog IC 100-Circuit Parity Report

Generated deterministically by `npm run bench:spice-parity` (`benchmarks/spice-parity.mjs`).

## Summary

- **Total circuits:** 100
- **Passed:** 100 / 100
- **Failed:** 0
- **Live `ngspice` oracle circuits:** 74 / 100
- **Analytic / golden reference circuits:** 26 / 100

## Category Breakdown

| Category | Passed | Live ngspice | Max Rel Error (non-zero ref) |
| --- | ---: | ---: | ---: |
| Resistor Ladders | 10/10 | 9/10 | 0.0000% |
| RC/RLC Filters | 15/15 | 10/15 | 0.2739% |
| Shockley Diodes | 10/10 | 9/10 | 0.9289% |
| Ebers-Moll BJT | 10/10 | 10/10 | 1.1540% |
| Level-1 MOSFET | 10/10 | 10/10 | 0.0000% |
| VDMOS Power | 8/8 | 0/8 | 4.1615% |
| BSIM3v3 (LEVEL=49) | 10/10 | 10/10 | 0.1286% |
| Controlled Sources | 10/10 | 10/10 | 0.0000% |
| Passive Parasitics | 6/6 | 0/6 | 0.0008% |
| Subcircuits & Params | 6/6 | 6/6 | 0.0002% |
| .measure Queries | 5/5 | 0/5 | 0.2496% |

## Per-Circuit Receipts (SHA-256)

| ID | Category | Circuit | Analysis | Oracle | Actual | Reference | Abs Err | SHA-256 (16) | Status |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | --- | --- |
| C001 | Resistor Ladders | 2-resistor divider (1k / 2k) | `op` | ngspice | 6.0000e+0 | 6.0000e+0 | 8.8818e-16 | `a16e30821a46aee8` | PASS |
| C002 | Resistor Ladders | 3-resistor stacked divider | `op` | ngspice | 6.0000e+0 | 6.0000e+0 | 0.0000e+0 | `415140a9bde5517c` | PASS |
| C003 | Resistor Ladders | Loaded voltage divider | `op` | ngspice | 3.3333e+0 | 3.3333e+0 | 3.3351e-13 | `883e7018392baede` | PASS |
| C004 | Resistor Ladders | Balanced Wheatstone bridge | `op` | analytic/golden | 1.7764e-15 | 0.0000e+0 | 1.7764e-15 | `641fd908a8452419` | PASS |
| C005 | Resistor Ladders | Unbalanced Wheatstone bridge | `op` | ngspice | 5.3846e+0 | 5.3846e+0 | 3.8369e-13 | `493b55bd96078bc5` | PASS |
| C006 | Resistor Ladders | 4-bit R-2R DAC ladder (MSB=1) | `op` | ngspice | 2.5000e+0 | 2.5000e+0 | 0.0000e+0 | `3ab3bae9d6994394` | PASS |
| C007 | Resistor Ladders | T-network attenuator | `op` | ngspice | 2.5000e+0 | 2.5000e+0 | 0.0000e+0 | `c0c2da8edd51bbd5` | PASS |
| C008 | Resistor Ladders | Pi-network attenuator | `op` | ngspice | 5.0000e+0 | 5.0000e+0 | 0.0000e+0 | `036402996eb9060a` | PASS |
| C009 | Resistor Ladders | 5-stage R-R ladder | `op` | ngspice | 4.6852e-1 | 4.6852e-1 | 2.8644e-14 | `8ad30ad644f14996` | PASS |
| C010 | Resistor Ladders | 10-stage R-R ladder | `op` | ngspice | 1.4648e-2 | 1.4648e-2 | 4.0298e-15 | `caf9f1bed4ebb2c8` | PASS |
| C011 | RC/RLC Filters | RC low-pass AC at fc (dec) | `ac` | ngspice | 7.0711e-1 | 7.0711e-1 | 3.5354e-10 | `73793ba7e79a5ab6` | PASS |
| C012 | RC/RLC Filters | RC low-pass AC (oct sweep) | `ac` | ngspice | 6.2268e-1 | 6.2268e-1 | 2.4143e-10 | `51b7dbc1b8477f78` | PASS |
| C013 | RC/RLC Filters | RC low-pass AC (lin sweep) | `ac` | ngspice | 4.6865e-1 | 4.6865e-1 | 1.0291e-10 | `1fed28d43e14e752` | PASS |
| C014 | RC/RLC Filters | RC high-pass AC at fc | `ac` | ngspice | 7.0711e-1 | 7.0711e-1 | 3.5357e-10 | `d8a129f2af212078` | PASS |
| C015 | RC/RLC Filters | CR-RC bandpass filter AC | `ac` | ngspice | 3.3333e-1 | 3.3333e-1 | 2.2219e-10 | `508e7d72e8a87c9b` | PASS |
| C016 | RC/RLC Filters | 2nd-order passive RC ladder AC | `ac` | ngspice | 5.0512e-1 | 5.0512e-1 | 5.3926e-10 | `7bd906fcf0ea727a` | PASS |
| C017 | RC/RLC Filters | Series RLC AC resonance (Q=2) | `ac` | ngspice | 2.0000e+0 | 2.0000e+0 | 4.0010e-10 | `65102ed6efff20d4` | PASS |
| C018 | RC/RLC Filters | Series RLC AC resonance (Q=10) | `ac` | ngspice | 1.0000e+1 | 1.0000e+1 | 1.0001e-8 | `73568cbd2077f718` | PASS |
| C019 | RC/RLC Filters | Parallel RLC tank impedance AC | `ac` | ngspice | 1.0000e+0 | 1.0000e+0 | 9.9998e-10 | `8460c2c6118e9fa0` | PASS |
| C020 | RC/RLC Filters | RL low-pass AC filter | `ac` | ngspice | 7.0711e-1 | 7.0711e-1 | 3.5343e-11 | `5343df86e2e5d46a` | PASS |
| C021 | RC/RLC Filters | RC step transient (tau=1ms, t=1ms) | `tran` | analytic/golden | 3.1561e+0 | 3.1606e+0 | 4.5165e-3 | `d830e14301d373e4` | PASS |
| C022 | RC/RLC Filters | RC step transient (tau=100us, t=200us) | `tran` | analytic/golden | 2.8491e+0 | 2.8534e+0 | 4.3357e-3 | `8408d93f26004e85` | PASS |
| C023 | RC/RLC Filters | RL step transient (tau=100us, t=100us) | `tran` | analytic/golden | 3.1519e+0 | 3.1606e+0 | 8.6563e-3 | `acd93d8c3b24c932` | PASS |
| C024 | RC/RLC Filters | High-Q RLC transient resonance (trapezoidal) | `tran` | analytic/golden | 1.9052e+0 | 1.9054e+0 | 1.4639e-4 | `8e3c1785901d7a4d` | PASS |
| C025 | RC/RLC Filters | PWL ramp into RC filter | `tran` | analytic/golden | 5.0000e+0 | 5.0000e+0 | 2.8912e-5 | `eb06fff5e5e3e5af` | PASS |
| C026 | Shockley Diodes | 1N4148 forward bias (5V / 1k) | `op` | ngspice | 6.5286e-1 | 6.5286e-1 | 9.0338e-8 | `dee17f697ac15e5e` | PASS |
| C027 | Shockley Diodes | 1N4148 forward bias (12V / 100) | `op` | ngspice | 8.6056e-1 | 8.6056e-1 | 2.6707e-7 | `ca9c4f30f2db41ca` | PASS |
| C028 | Shockley Diodes | 1N4148 low-current bias (5V / 100k) | `op` | ngspice | 4.4398e-1 | 4.4398e-1 | 1.4055e-7 | `0a5069c6960ace1f` | PASS |
| C029 | Shockley Diodes | Reverse-biased diode | `op` | ngspice | -5.0000e+0 | -5.0000e+0 | 8.8818e-16 | `32222ba5c8645b24` | PASS |
| C030 | Shockley Diodes | Two series diodes reference | `op` | ngspice | 1.3760e+0 | 1.3760e+0 | 4.5576e-7 | `5cc0a135e77df17f` | PASS |
| C031 | Shockley Diodes | Diode clipper at 3V clamp | `op` | ngspice | 3.6623e+0 | 3.6623e+0 | 1.6545e-5 | `3481690a438a4165` | PASS |
| C032 | Shockley Diodes | Schottky diode low-Vf forward drop | `op` | ngspice | 2.9298e-1 | 2.9298e-1 | 9.8416e-8 | `4b70791b8a3c3a25` | PASS |
| C033 | Shockley Diodes | Diode OR gate (5V / 0V inputs) | `op` | ngspice | 4.3075e+0 | 4.3074e+0 | 1.3233e-4 | `75bc3f2b60802ba1` | PASS |
| C034 | Shockley Diodes | Diode small-signal AC dynamic resistance | `ac` | ngspice | 5.9653e-3 | 5.9646e-3 | 7.7238e-7 | `270f16118427275d` | PASS |
| C035 | Shockley Diodes | Diode DC sweep (0V to 1V) | `dc` | analytic/golden | 6.2910e-1 | 6.3500e-1 | 5.8986e-3 | `7afa584b138c3c17` | PASS |
| C036 | Ebers-Moll BJT | NPN common-emitter DC bias | `op` | ngspice | 1.7246e+0 | 1.7246e+0 | 4.7253e-7 | `b3fd01fe17bd7be5` | PASS |
| C037 | Ebers-Moll BJT | NPN emitter-degenerated CE DC | `op` | ngspice | 9.0934e+0 | 9.0935e+0 | 3.6133e-5 | `15ce1f014e1ac980` | PASS |
| C038 | Ebers-Moll BJT | NPN emitter follower DC | `op` | ngspice | 4.3078e+0 | 4.3078e+0 | 2.3331e-7 | `6ce3365b693c8a50` | PASS |
| C039 | Ebers-Moll BJT | NPN saturated switch DC | `op` | ngspice | 7.0356e-2 | 7.0356e-2 | 1.6425e-8 | `18c5b59bd5e689ce` | PASS |
| C040 | Ebers-Moll BJT | NPN common-emitter AC gain | `ac` | ngspice | 1.1244e+2 | 1.1252e+2 | 7.9132e-2 | `289843a6dd61545b` | PASS |
| C041 | Ebers-Moll BJT | NPN CE AC gain with Early effect (VAF=100) | `ac` | ngspice | 1.1016e+2 | 1.1020e+2 | 3.8591e-2 | `c82d74c8626b28c5` | PASS |
| C042 | Ebers-Moll BJT | NPN emitter follower AC gain | `ac` | ngspice | 9.9404e-1 | 9.9404e-1 | 2.3980e-9 | `6330bce3a4476bb8` | PASS |
| C043 | Ebers-Moll BJT | NPN differential pair DC bias | `op` | ngspice | 9.3568e+0 | 9.3568e+0 | 9.3943e-8 | `35e4d6e755d30119` | PASS |
| C044 | Ebers-Moll BJT | NPN current mirror DC | `op` | ngspice | 5.4179e+0 | 5.4179e+0 | 9.8712e-9 | `28823d455baae9ff` | PASS |
| C045 | Ebers-Moll BJT | PNP common-emitter DC bias | `op` | ngspice | 2.8730e+0 | 2.9065e+0 | 3.3542e-2 | `2e7a1d2646a97cd7` | PASS |
| C046 | Level-1 MOSFET | NMOS saturation DC bias | `op` | ngspice | 4.1202e+0 | 4.1202e+0 | 4.0857e-9 | `a10b1e67c9a1a9a0` | PASS |
| C047 | Level-1 MOSFET | NMOS triode DC bias | `op` | ngspice | 2.2749e-1 | 2.2749e-1 | 2.0637e-9 | `4663be83562a9b18` | PASS |
| C048 | Level-1 MOSFET | NMOS with body effect (GAMMA=0.5) | `op` | ngspice | 1.0853e+0 | 1.0853e+0 | 4.8263e-8 | `b1a2d2c21842b357` | PASS |
| C049 | Level-1 MOSFET | NMOS common-source AC gain | `ac` | ngspice | 2.6400e+0 | 2.6400e+0 | 5.3557e-9 | `13ac90c28edd626d` | PASS |
| C050 | Level-1 MOSFET | PMOS saturation DC bias | `op` | ngspice | 1.7450e+0 | 1.7450e+0 | 6.4015e-9 | `6ba9b18895b79dca` | PASS |
| C051 | Level-1 MOSFET | CMOS inverter DC (Vin=0V -> High) | `op` | ngspice | 5.0000e+0 | 5.0000e+0 | 1.1635e-13 | `b022ffe58b66ddd5` | PASS |
| C052 | Level-1 MOSFET | CMOS inverter DC (Vin=2.5V -> Mid) | `op` | ngspice | 2.5000e+0 | 2.5000e+0 | 6.2617e-14 | `ecfce920e097d293` | PASS |
| C053 | Level-1 MOSFET | CMOS inverter DC (Vin=5V -> Low) | `op` | ngspice | 1.1651e-9 | 1.1651e-9 | 3.6747e-22 | `c5234e32b598dcd2` | PASS |
| C054 | Level-1 MOSFET | 10-stage CMOS inverter chain (SoA batch) | `op` | ngspice | 5.0000e+0 | 5.0000e+0 | 1.1724e-13 | `ca5e857cf2e98501` | PASS |
| C055 | Level-1 MOSFET | NMOS current mirror DC | `op` | ngspice | 2.3188e+0 | 2.3188e+0 | 1.5216e-10 | `b941f3c4c53d542b` | PASS |
| C056 | VDMOS Power | N-channel VDMOS saturation DC | `op` | analytic/golden | 8.0982e+0 | 8.1500e+0 | 5.1839e-2 | `c68833cfa657da9d` | PASS |
| C057 | VDMOS Power | N-channel VDMOS triode (on-state) DC | `op` | analytic/golden | 3.2335e-1 | 3.2000e-1 | 3.3462e-3 | `621378dd3e06e11f` | PASS |
| C058 | VDMOS Power | N-channel VDMOS cutoff DC | `op` | analytic/golden | 1.2000e+1 | 1.2000e+1 | 1.3003e-10 | `8d8ad8b7f2220bcd` | PASS |
| C059 | VDMOS Power | P-channel VDMOS saturation DC | `op` | analytic/golden | 3.1993e+0 | 3.1200e+0 | 7.9288e-2 | `21070543321606c8` | PASS |
| C060 | VDMOS Power | N-channel VDMOS intrinsic body diode conduction | `op` | analytic/golden | -8.9116e-1 | -8.9000e-1 | 1.1564e-3 | `e582040862526c2a` | PASS |
| C061 | VDMOS Power | P-channel VDMOS intrinsic body diode conduction | `op` | analytic/golden | 9.1115e-1 | 9.1000e-1 | 1.1494e-3 | `49fc027a0fa060bf` | PASS |
| C062 | VDMOS Power | VDMOS common-source AC gain | `ac` | analytic/golden | 3.5936e+0 | 3.4500e+0 | 1.4357e-1 | `aed3fd1b6c6103c4` | PASS |
| C063 | VDMOS Power | VDMOS inductive buck switching transient | `tran` | analytic/golden | 1.2011e+1 | 1.2000e+1 | 1.1216e-2 | `bec691b6e5b9a0a0` | PASS |
| C064 | BSIM3v3 (LEVEL=49) | BSIM3v3 NMOS saturation DC | `op` | ngspice | 1.4464e+0 | 1.4464e+0 | 5.3894e-6 | `d78a64dd19ec5d46` | PASS |
| C065 | BSIM3v3 (LEVEL=49) | BSIM3v3 NMOS triode DC | `op` | ngspice | 1.3389e-1 | 1.3389e-1 | 6.2511e-7 | `b751dabecb965072` | PASS |
| C066 | BSIM3v3 (LEVEL=49) | BSIM3v3 PMOS saturation DC | `op` | ngspice | 3.1502e-1 | 3.1502e-1 | 5.0704e-6 | `3f3e555743ace32e` | PASS |
| C067 | BSIM3v3 (LEVEL=49) | BSIM3v3 CMOS inverter DC (Vin=0V) | `op` | ngspice | 1.8000e+0 | 1.8000e+0 | 1.7044e-8 | `36df0314b237707b` | PASS |
| C068 | BSIM3v3 (LEVEL=49) | BSIM3v3 CMOS inverter DC (Vin=0.9V) | `op` | ngspice | 7.3903e-1 | 7.3903e-1 | 1.4753e-6 | `eedb5e724dee830a` | PASS |
| C069 | BSIM3v3 (LEVEL=49) | BSIM3v3 CMOS inverter DC (Vin=1.8V) | `op` | ngspice | 2.7243e-9 | 1.3987e-9 | 1.3256e-9 | `19707bda020d66e4` | PASS |
| C070 | BSIM3v3 (LEVEL=49) | BSIM3v3 CMOS inverter AC gain | `ac` | ngspice | 1.4366e+1 | 1.4366e+1 | 1.1258e-4 | `013e608bcc962ea5` | PASS |
| C071 | BSIM3v3 (LEVEL=49) | BSIM3v3 differential pair DC bias | `op` | ngspice | 1.5500e+0 | 1.5500e+0 | 1.4442e-12 | `a522891d111d3bdc` | PASS |
| C072 | BSIM3v3 (LEVEL=49) | BSIM3v3 differential pair AC gain | `ac` | ngspice | 5.9874e-1 | 5.9951e-1 | 7.7112e-4 | `38f38bed7370e9e7` | PASS |
| C073 | BSIM3v3 (LEVEL=49) | BSIM3v3 cascode current mirror DC | `op` | ngspice | 1.5939e+0 | 1.5936e+0 | 3.5034e-4 | `e00ee2450e775f64` | PASS |
| C074 | Controlled Sources | VCVS (E) non-inverting gain DC | `op` | ngspice | 7.0000e+0 | 7.0000e+0 | 0.0000e+0 | `d2669b9e122ec0f1` | PASS |
| C075 | Controlled Sources | VCVS (E) AC transfer | `ac` | ngspice | 5.0000e+0 | 5.0000e+0 | 0.0000e+0 | `10efe02a4914d254` | PASS |
| C076 | Controlled Sources | VCCS (G) transconductance DC | `op` | ngspice | 4.0000e+0 | 4.0000e+0 | 0.0000e+0 | `0680b4aac4f9f235` | PASS |
| C077 | Controlled Sources | VCCS (G) AC with RC load | `ac` | ngspice | 7.0711e+0 | 7.0711e+0 | 3.5354e-9 | `4890c25aef3dbd60` | PASS |
| C078 | Controlled Sources | CCVS (H) transresistance DC | `op` | ngspice | 1.0000e+1 | 1.0000e+1 | 0.0000e+0 | `97fe2afd596b6343` | PASS |
| C079 | Controlled Sources | CCVS (H) AC transresistance | `ac` | ngspice | 5.0000e+0 | 5.0000e+0 | 0.0000e+0 | `983684b853b44c52` | PASS |
| C080 | Controlled Sources | CCCS (F) current gain DC | `op` | ngspice | 2.0000e+1 | 2.0000e+1 | 0.0000e+0 | `c3612b8018445c55` | PASS |
| C081 | Controlled Sources | CCCS (F) AC current gain | `ac` | ngspice | 6.0000e+0 | 6.0000e+0 | 1.2000e-8 | `78270b7b88567697` | PASS |
| C082 | Controlled Sources | Op-amp macromodel inverting amp DC | `op` | ngspice | -4.7000e+0 | -4.7000e+0 | 2.7027e-12 | `c6c0db75f82cc4a9` | PASS |
| C083 | Controlled Sources | Op-amp macromodel differential amp DC | `op` | ngspice | 8.0000e+0 | 8.0000e+0 | 0.0000e+0 | `fa43a5cbbc7794c6` | PASS |
| C084 | Passive Parasitics | Capacitor ESR+ESL at SRF (100uF, 50m, 10nH) | `ac` | analytic/golden | 5.0000e-2 | 5.0000e-2 | 2.5000e-9 | `916853c0fa9c9eff` | PASS |
| C085 | Passive Parasitics | Capacitor ESR+ESL above SRF (inductive) | `ac` | analytic/golden | 7.9059e-2 | 7.9059e-2 | 3.9530e-9 | `372faffba095751a` | PASS |
| C086 | Passive Parasitics | Capacitor leakage resistance (rleak) DC | `op` | analytic/golden | 5.0000e+0 | 5.0000e+0 | 0.0000e+0 | `660722a8addc2a7f` | PASS |
| C087 | Passive Parasitics | Inductor DCR DC voltage drop | `op` | analytic/golden | 9.0000e+0 | 9.0000e+0 | 0.0000e+0 | `6796e5c2d78bf7e4` | PASS |
| C088 | Passive Parasitics | Inductor DCR+Cp+Rcore parallel SRF AC | `ac` | analytic/golden | 9.9010e+0 | 9.9010e+0 | 9.8030e-8 | `3cf6713b3381df57` | PASS |
| C089 | Passive Parasitics | Capacitor ESR initial step jump transient | `tran` | analytic/golden | 1.0090e+0 | 1.0090e+0 | 8.4896e-6 | `ed287c8938c58307` | PASS |
| C090 | Subcircuits & Params | Parameterized divider .subckt | `op` | ngspice | 8.0000e+0 | 8.0000e+0 | 0.0000e+0 | `97d29391950abeda` | PASS |
| C091 | Subcircuits & Params | Nested 2-level RC filter .subckt AC | `ac` | ngspice | 5.0512e-1 | 5.0512e-1 | 5.3926e-10 | `459cfa1ec33e381c` | PASS |
| C092 | Subcircuits & Params | Parameterized 2-stage CMOS inverter .subckt | `op` | ngspice | 5.0000e+0 | 5.0000e+0 | 1.1635e-13 | `dae1e983721e105c` | PASS |
| C093 | Subcircuits & Params | .param math expressions ({sqrt}, {pow}) | `op` | ngspice | 8.0000e+0 | 8.0000e+0 | 0.0000e+0 | `80bd0f1da0cab228` | PASS |
| C094 | Subcircuits & Params | Parameterized gain stage .subckt | `op` | ngspice | 3.0000e+0 | 3.0000e+0 | 0.0000e+0 | `8e1a900984baf2a2` | PASS |
| C095 | Subcircuits & Params | Parameterized BSIM3v3 inverter .subckt | `op` | ngspice | 7.3903e-1 | 7.3903e-1 | 1.4753e-6 | `6e53dd9b14649a54` | PASS |
| C096 | .measure Queries | .meas tran TRIG/TARG 10%-90% RC rise time | `measure` | analytic/golden | 2.2027e-3 | 2.1972e-3 | 5.4832e-6 | `aab598616b74782a` | PASS |
| C097 | .measure Queries | .meas tran MAX on sine wave | `measure` | analytic/golden | 5.0000e+0 | 5.0000e+0 | 0.0000e+0 | `24d186e26c0ef93c` | PASS |
| C098 | .measure Queries | .meas tran AVG on offset sine wave | `measure` | analytic/golden | 2.5000e+0 | 2.5000e+0 | 8.8818e-16 | `5d90b6ef0afee451` | PASS |
| C099 | .measure Queries | .meas ac -3dB bandwidth of RC low-pass | `measure` | analytic/golden | 1.5916e+2 | 1.5915e+2 | 2.9710e-4 | `65c473132abc485e` | PASS |
| C100 | .measure Queries | .meas dc CMOS inverter switching threshold | `measure` | analytic/golden | 2.5000e+0 | 2.5000e+0 | 4.4409e-15 | `cba885de5e25ccf9` | PASS |
