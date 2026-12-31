use crate::{IdentityBody, Packet, ProtoError};
use serde_json::Value;

pub fn validate_device_type(kind: &str) -> Result<(), ProtoError> {
    if !matches!(kind, "desktop" | "laptop" | "phone" | "tablet" | "tv") {
        return Err(ProtoError::InvalidIdentity("invalid device type"));
    }
    Ok(())
}

pub fn parse_identity(packet: Packet) -> Result<IdentityBody, ProtoError> {
    if packet.packet_type != "kdeconnect.identity" {
        return Err(ProtoError::InvalidIdentity("expected identity"));
    }
    let identity: IdentityBody = serde_json::from_value(Value::Object(packet.body))?;
    identity.validate()?;
    Ok(identity)
}

/// The identity sent before TLS. KDE Connect 26.12 leaves out the type and capabilities here,
/// and only the one inside TLS is trusted.
pub fn parse_discovery_identity(mut packet: Packet) -> Result<IdentityBody, ProtoError> {
    for (key, value) in [
        ("deviceType", Value::from("desktop")),
        ("incomingCapabilities", Value::Array(vec![])),
        ("outgoingCapabilities", Value::Array(vec![])),
    ] {
        packet.body.entry(key).or_insert(value);
    }
    parse_identity(packet)
}

pub fn identity_packet(identity: &IdentityBody) -> Result<Packet, ProtoError> {
    Ok(Packet {
        id: 0,
        packet_type: "kdeconnect.identity".into(),
        body: serde_json::from_value(serde_json::to_value(identity)?)?,
        payload_size: None,
        payload_transfer_info: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_discovery_identity_may_leave_out_type_and_capabilities() {
        let packet = |body| Packet {
            id: 0,
            packet_type: "kdeconnect.identity".into(),
            body: serde_json::from_value(body).unwrap(),
            payload_size: None,
            payload_transfer_info: None,
        };
        let id = "a".repeat(32);
        let short = serde_json::json!({
            "deviceId":id,"deviceName":"Phone","protocolVersion":8,"tcpPort":1716
        });
        assert!(parse_identity(packet(short.clone())).is_err());
        let identity = parse_discovery_identity(packet(short)).unwrap();
        assert_eq!(identity.tcp_port, Some(1716));
        assert!(identity.incoming_capabilities.is_empty());
        for body in [
            serde_json::json!({"deviceName":"Phone","protocolVersion":8}),
            serde_json::json!({"deviceId":id,"deviceName":"Phone","deviceType":"toaster"}),
        ] {
            assert!(parse_discovery_identity(packet(body)).is_err());
        }
    }
    #[test]
    fn capability_and_type_limits() {
        let mut identity = IdentityBody {
            device_id: "a".repeat(32),
            device_name: "Phone".into(),
            device_type: "phone".into(),
            protocol_version: 8,
            incoming_capabilities: vec!["a".repeat(64); 64],
            outgoing_capabilities: vec![],
            tcp_port: Some(1716),
        };
        assert!(identity.validate().is_ok());
        identity.incoming_capabilities.push("x".into());
        assert!(identity.validate().is_err());
        for bad in ["", "a-b", "A", "é", &"a".repeat(65)] {
            identity.incoming_capabilities = vec![bad.into()];
            assert!(identity.validate().is_err());
        }
        identity.incoming_capabilities.clear();
        for kind in ["desktop", "laptop", "phone", "tablet", "tv"] {
            identity.device_type = kind.into();
            assert!(parse_identity(identity_packet(&identity).unwrap()).is_ok());
        }
        identity.device_type = "smartphone".into();
        assert!(identity.validate().is_err());
    }
}
