//! Core Home Hub state engine, WIT-typed plugin registry, and automation evaluator.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Domain {
    Light,
    Switch,
    Sensor,
    BinarySensor,
    Climate,
    Cover,
    Lock,
    MediaPlayer,
    Notify,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "tag", content = "val", rename_all = "kebab-case")]
pub enum StateValue {
    OnOff(bool),
    Numeric(f64),
    Text(String),
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "tag", content = "val", rename_all = "kebab-case")]
pub enum AttributeValue {
    BoolVal(bool),
    IntVal(i64),
    FloatVal(f64),
    StrVal(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Attribute {
    pub key: String,
    pub val: AttributeValue,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityDescriptor {
    pub entity_id: String,
    pub domain: Domain,
    pub name: String,
    pub area: Option<String>,
    pub device_id: Option<String>,
    pub unit_of_measurement: Option<String>,
    pub supported_features: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityState {
    pub entity_id: String,
    pub state: StateValue,
    pub attributes: Vec<Attribute>,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceCall {
    pub entity_id: String,
    pub service: String,
    pub params: Vec<Attribute>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationRule {
    pub id: String,
    pub name: String,
    pub trigger_entity_id: String,
    pub trigger_to: StateValue,
    pub actions: Vec<ServiceCall>,
}

#[derive(Debug, Default)]
pub struct HubCore {
    pub entities: BTreeMap<String, EntityDescriptor>,
    pub states: BTreeMap<String, EntityState>,
    pub entity_plugin: BTreeMap<String, String>,
    pub automations: Vec<AutomationRule>,
}

impl HubCore {
    pub fn register_entities(&mut self, plugin_id: &str, list: Vec<EntityDescriptor>) {
        for e in list {
            self.entity_plugin.insert(e.entity_id.clone(), plugin_id.to_string());
            self.entities.insert(e.entity_id.clone(), e);
        }
    }

    /// Applies incoming state updates and returns any automation actions triggered by transitions.
    pub fn report_states(&mut self, list: Vec<EntityState>) -> Vec<ServiceCall> {
        let mut triggered = Vec::new();
        for s in list {
            let prev = self.states.get(&s.entity_id).cloned();
            let changed_to_match = |rule: &AutomationRule| {
                rule.trigger_entity_id == s.entity_id
                    && rule.trigger_to == s.state
                    && prev.as_ref().is_none_or(|p| p.state != rule.trigger_to)
            };
            for rule in &self.automations {
                if changed_to_match(rule) {
                    triggered.extend(rule.actions.clone());
                }
            }
            self.states.insert(s.entity_id.clone(), s);
        }
        triggered
    }

    pub fn plugin_for(&self, entity_id: &str) -> Option<&str> {
        self.entity_plugin.get(entity_id).map(String::as_str)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registers_entities_and_evaluates_state_transition_automations() {
        let mut hub = HubCore::default();
        hub.register_entities(
            "zigbee2mqtt",
            vec![EntityDescriptor {
                entity_id: "binary_sensor.hallway_motion".into(),
                domain: Domain::BinarySensor,
                name: "Hallway Motion".into(),
                area: Some("hallway".into()),
                device_id: None,
                unit_of_measurement: None,
                supported_features: vec![],
            }],
        );
        hub.automations.push(AutomationRule {
            id: "auto_hallway".into(),
            name: "Hallway motion light".into(),
            trigger_entity_id: "binary_sensor.hallway_motion".into(),
            trigger_to: StateValue::OnOff(true),
            actions: vec![ServiceCall {
                entity_id: "light.hallway_ceiling".into(),
                service: "turn_on".into(),
                params: vec![Attribute {
                    key: "brightness".into(),
                    val: AttributeValue::IntVal(255),
                }],
            }],
        });

        let actions = hub.report_states(vec![EntityState {
            entity_id: "binary_sensor.hallway_motion".into(),
            state: StateValue::OnOff(true),
            attributes: vec![],
            updated_at_ms: 1000,
        }]);
        assert_eq!(actions.len(), 1);
        assert_eq!(actions[0].entity_id, "light.hallway_ceiling");
        assert_eq!(actions[0].service, "turn_on");

        // Re-reporting the same state should not re-trigger
        let repeat = hub.report_states(vec![EntityState {
            entity_id: "binary_sensor.hallway_motion".into(),
            state: StateValue::OnOff(true),
            attributes: vec![],
            updated_at_ms: 2000,
        }]);
        assert!(repeat.is_empty());
        assert_eq!(hub.plugin_for("binary_sensor.hallway_motion"), Some("zigbee2mqtt"));
    }
}
