//! Learning resides on existing synapses into MBONs. The policy code is fixed.
//! Adapted from Fly Shogi for Chess (1,880 compact turn-relative move labels).
use crate::{
    lif::{self, Graph},
    moves::{self, NUM_MOVE_LABELS},
};
use serde::{Deserialize, Serialize};
use shakmaty::{Chess, Square};

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct OnlineLearningParams {
    pub eta_move: f64,
    pub eta_outcome: f64,
    pub discount_gamma: f64,
    pub max_step_delta: f64,
    pub target: String,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct LastGameSummary {
    pub game_id: u64,
    pub outcome: String,
    pub reason: String,
    pub fly_moves: usize,
    pub synapses_changed: usize,
    pub mean_abs_delta: f64,
    pub max_abs_delta: f64,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct OnlineLearningMeta {
    pub online_version: String,
    pub source_model: String,
    pub source_sha256: String,
    pub games_completed: usize,
    pub fly_moves_total: usize,
    pub online_updates: usize,
    pub last_saved_at: String,
    pub params: OnlineLearningParams,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_game: Option<LastGameSummary>,
}

#[derive(Deserialize, Serialize, Clone)]
pub struct Circuit {
    pub version: String,
    pub kc: Vec<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<usize>,
    pub mbon: Vec<usize>,
    pub edges: Vec<usize>,
    pub pres: Vec<usize>,
    pub groups: Vec<usize>,
    pub gains: Vec<f32>,
    pub samples: usize,
    pub updates: usize,
    pub code_seed: u64,
    #[serde(default = "default_steps")]
    pub steps: usize,
    #[serde(default = "default_time_bins")]
    pub time_bins: usize,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub observation_start: usize,
    #[serde(default, skip_serializing_if = "is_false")]
    pub categorical_input: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub kc_input: bool,
    #[serde(default = "default_input_replicas", skip_serializing_if = "is_one")]
    pub kc_replicas: usize,
    #[serde(default)]
    pub structured_code: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub online_learning: Option<OnlineLearningMeta>,
}

fn default_steps() -> usize {
    400
}
fn default_time_bins() -> usize {
    1
}
fn is_zero(value: &usize) -> bool {
    *value == 0
}
fn is_false(value: &bool) -> bool {
    !*value
}
fn default_input_replicas() -> usize {
    1
}
fn is_one(value: &usize) -> bool {
    *value == 1
}

impl Circuit {
    pub fn source_neurons(&self) -> &[usize] {
        if self.sources.is_empty() {
            &self.kc
        } else {
            &self.sources
        }
    }

    pub fn run(
        &self,
        g: &Graph,
        input_pool: &[usize],
        p: &Chess,
        last_move: Option<(Square, Square)>,
        seed: u64,
        dense: &[f32],
    ) -> Result<lif::ResultData, String> {
        let bits = if self.categorical_input {
            crate::encoding::encode_categorical(p, last_move).to_vec()
        } else {
            crate::encoding::encode(p).to_vec()
        };
        let dim = bits.len();
        if self.kc_input && self.categorical_input && self.kc_replicas > 1 {
            let map = lif::input_map(&self.kc, 29, self.kc.len());
            let mut events = vec![Vec::new(); self.steps];
            let stimulus_seed = lif::mix(seed);
            for (feature, &bit) in bits.iter().enumerate() {
                if bit == 0 {
                    continue;
                }
                for replica in 0..self.kc_replicas {
                    let target = map[(replica * dim + feature) % map.len()];
                    let slot = feature * self.kc_replicas + replica;
                    for (t, step) in events.iter_mut().enumerate() {
                        let draw = lif::mix(
                            stimulus_seed
                                ^ (t as u64).wrapping_mul(0xd1342543de82ef95)
                                ^ (slot as u64).wrapping_mul(0x9e3779b97f4a7c15),
                        );
                        if ((draw >> 11) as f64) * (1.0 / 9007199254740992.0)
                            < 0.045 / self.kc_replicas as f64
                        {
                            step.push(target);
                        }
                    }
                }
            }
            let cfg = lif::Simulation {
                steps: self.steps,
                direct: self.kc.clone(),
                active: vec![true; self.kc.len()],
                rate_hz: 450.0 / self.kc_replicas as f64,
                seed: stimulus_seed,
                outputs: self.mbon.clone(),
                disconnected: false,
                events: Some(events),
                trace: false,
            };
            return lif::simulate_gains_window(
                g,
                &cfg,
                Some(dense),
                self.time_bins,
                self.observation_start,
            );
        }
        let input_pool = if self.kc_input {
            &self.kc[..]
        } else {
            input_pool
        };
        let replicas = if self.kc_input && self.categorical_input {
            1
        } else {
            2
        };
        if input_pool.len() < dim * replicas {
            return Err("Input pool too small for fixed encoding".into());
        }
        let map = lif::input_map(input_pool, 29, dim * replicas);
        let mut direct = Vec::with_capacity(dim * replicas);
        let mut active = Vec::with_capacity(dim * replicas);
        for (f, &bit) in bits.iter().enumerate() {
            for replica in 0..replicas {
                direct.push(map[replica * dim + f]);
                active.push(bit != 0);
            }
        }
        let cfg = lif::Simulation {
            steps: self.steps,
            direct,
            active,
            rate_hz: (if self.categorical_input { 225.0 } else { 150.0 }) * 2.0 / replicas as f64,
            seed: lif::mix(seed),
            outputs: self.mbon.clone(),
            disconnected: false,
            events: None,
            trace: false,
        };
        lif::simulate_gains_window(g, &cfg, Some(dense), self.time_bins, self.observation_start)
    }

    pub fn validate(&self, g: &Graph) -> Result<(), String> {
        let n = self.edges.len();
        if !["kc-mbon-v2", "mbon-input-v1"].contains(&self.version.as_str())
            || (self.version == "mbon-input-v1" && self.sources.is_empty())
            || self.steps == 0
            || self.steps > 2400
            || ![1, 4].contains(&self.time_bins)
            || self.observation_start >= self.steps
            || ![1, 4, 8].contains(&self.kc_replicas)
            || (self.kc_replicas > 1 && (!self.kc_input || !self.categorical_input))
            || (self.steps - self.observation_start) % self.time_bins != 0
            || n == 0
            || self.pres.len() != n
            || self.groups.len() != n
            || self.gains.len() != n
            || self
                .kc
                .iter()
                .chain(&self.mbon)
                .chain(&self.sources)
                .any(|&i| i >= g.ids.len())
        {
            return Err("Invalid circuit".into());
        }
        let mut allowed = vec![false; g.ids.len()];
        for &source in self.source_neurons() {
            allowed[source] = true;
        }
        for i in 0..n {
            let (e, p, c) = (self.edges[i], self.pres[i], self.groups[i]);
            if p >= g.ids.len()
                || e >= g.targets.len()
                || c >= self.mbon.len()
                || !allowed[p]
                || e < g.offsets[p]
                || e >= g.offsets[p + 1]
                || g.targets[e] as usize != self.mbon[c]
                || g.weights[e] <= 0
                || !self.gains[i].is_finite()
                || !(0.05..=3.0).contains(&self.gains[i])
            {
                return Err("Invalid plastic edge".into());
            }
        }
        Ok(())
    }

    pub fn dense(&self, g: &Graph) -> Vec<f32> {
        let mut v = vec![1.0; g.weights.len()];
        for (&e, &gain) in self.edges.iter().zip(&self.gains) {
            v[e] = gain;
        }
        v
    }

    /// Fixed structured Rademacher readout code (±1.0) sharing chess move attributes
    /// (destination square, origin square, direction/promotion/castling class, unique move).
    pub fn code(&self, label: usize, group: usize) -> f64 {
        let key = if self.structured_code {
            let info = moves::label_info(label);
            match group % 4 {
                0 => info.to as usize,
                1 => 64 + info.from as usize,
                2 => {
                    128 + (info.dir_class as usize) * 6
                        + info.promo as usize
                        + if info.is_castle_like { 100 } else { 0 }
                }
                _ => 256 + label,
            }
        } else {
            label
        };
        if lif::mix(self.code_seed ^ (key as u64).wrapping_mul(0xd1342543de82ef95) ^ group as u64)
            & 1
            == 0
        {
            1.0
        } else {
            -1.0
        }
    }

    /// Spike-weighted synaptic drive into MBONs, relative to the same connections at gain=1.
    pub fn activity(&self, g: &Graph, counts: &[u32]) -> Vec<f64> {
        assert_eq!(counts.len(), g.ids.len() * self.time_bins);
        let mut sums = vec![0.0; self.mbon.len() * self.time_bins];
        let mut norms = vec![0.0; sums.len()];
        for bin in 0..self.time_bins {
            for i in 0..self.edges.len() {
                let w = counts[bin * g.ids.len() + self.pres[i]] as f64
                    * g.weights[self.edges[i]] as f64;
                let c = bin * self.mbon.len() + self.groups[i];
                sums[c] += w * self.gains[i] as f64;
                norms[c] += w;
            }
        }
        sums.iter()
            .zip(norms)
            .map(|(&s, n)| if n > 0.0 { 1.0 - s / n } else { 0.0 })
            .collect()
    }

    pub fn logits(&self, g: &Graph, counts: &[u32]) -> Vec<f64> {
        let activity = self.activity(g, counts);
        (0..NUM_MOVE_LABELS)
            .map(|l| {
                activity
                    .iter()
                    .enumerate()
                    .map(|(c, &v)| self.code(l, c) * v)
                    .sum::<f64>()
                    / (activity.len() as f64).sqrt()
            })
            .collect()
    }

    pub fn info(&self) -> serde_json::Value {
        serde_json::json!({
            "method": self.version,
            "positions": self.samples,
            "updates": self.updates,
            "plastic_edges": self.edges.len(),
            "changed_edges": self.gains.iter().filter(|&&v| v != 1.0).count(),
            "plastic_targets": "MBON",
            "kc": self.kc.len(),
            "plastic_sources": self.source_neurons().len(),
            "mbon": self.mbon.len(),
            "duration_ms": self.steps as f64 * 0.1,
            "observation_start_ms": self.observation_start as f64 * 0.1,
            "time_bins": self.time_bins,
            "structured_code": self.structured_code,
            "move_labels": NUM_MOVE_LABELS,
            "input_dimensions": if self.categorical_input {
                crate::encoding::CATEGORICAL_DIM
            } else {
                crate::encoding::DIM
            },
            "input_replicas": if self.kc_input && self.categorical_input {
                self.kc_replicas
            } else {
                2
            },
            "input_target": if self.kc_input { "KC" } else { "感覚ニューロン" }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use shakmaty::Color;

    #[test]
    fn structured_code_shares_chess_move_attributes_without_merging_labels() {
        let mut c: Circuit = serde_json::from_value(serde_json::json!({
            "version":"kc-mbon-v2", "kc":[], "mbon":[], "edges":[],
            "pres":[], "groups":[], "gains":[], "samples":0, "updates":0,
            "code_seed":73
        }))
        .unwrap();
        assert!(!c.structured_code);
        c.structured_code = true;
        let pos = Chess::default();
        let e2e4 = moves::parse_uci_legal(&pos, "e2e4").unwrap();
        let d2d4 = moves::parse_uci_legal(&pos, "d2d4").unwrap();
        let e2e3 = moves::parse_uci_legal(&pos, "e2e3").unwrap();
        let a = moves::move_to_label(&e2e4, Color::White).unwrap();
        let b = moves::move_to_label(&d2d4, Color::White).unwrap();
        let d = moves::move_to_label(&e2e3, Color::White).unwrap();
        for group in 0..388 {
            // e2e4 and e2e3 share origin square (group % 4 == 1) and direction N (group % 4 == 2)
            if group % 4 == 1 || group % 4 == 2 {
                assert_eq!(c.code(a, group), c.code(d, group));
            }
            // e2e4 and d2d4 share direction N (group % 4 == 2)
            if group % 4 == 2 {
                assert_eq!(c.code(a, group), c.code(b, group));
            }
        }
        assert!(
            (3..388)
                .step_by(4)
                .any(|group| c.code(a, group) != c.code(b, group))
        );
    }
}
