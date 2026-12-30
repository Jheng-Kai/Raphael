mod computer;
mod phone;
mod pictures;
mod wire;

pub use computer::{Events, Gate, serve};
pub use iroh::{Endpoint, EndpointAddr, EndpointId, SecretKey, endpoint::Connection};
use iroh::{
    RelayMode,
    address_lookup::{AddrFilter, PkarrPublisher, PkarrResolver},
    endpoint::{QuicTransportConfig, presets},
};
pub use phone::Phone;
pub use pictures::{Picture, send_pictures};
pub use wire::{Code, Error, Event, Pair, Request, Result, VERSION};

const ALPN: &[u8] = b"raphael/phone/1";

fn publication() -> AddrFilter {
    AddrFilter::relay_only()
}

fn transport(computer: bool) -> QuicTransportConfig {
    let config = QuicTransportConfig::builder()
        .default_path_max_idle_timeout(std::time::Duration::from_secs(4))
        .default_path_keep_alive_interval(std::time::Duration::from_secs(1));
    if !computer {
        return config.build();
    }
    config
        .max_concurrent_uni_streams(0u32.into())
        .max_concurrent_bidi_streams((1 + computer::REQUESTS as u32).into())
        .receive_window((wire::REQUEST as u32).into())
        .datagram_receive_buffer_size(None)
        .build()
}

pub async fn bind(key: SecretKey, computer: bool, offline: bool) -> Result<Endpoint> {
    let mut builder = Endpoint::builder(presets::Minimal)
        .transport_config(transport(computer))
        .secret_key(key);
    if computer {
        builder = builder.alpns(vec![ALPN.to_vec()]);
    }
    if offline {
        builder = builder
            .relay_mode(RelayMode::Disabled)
            .clear_ip_transports()
            .bind_addr("127.0.0.1:0")
            .map_err(|_| Error::Offline)?;
    } else {
        builder = builder.relay_mode(RelayMode::Default);
        builder = if computer {
            builder.address_lookup(PkarrPublisher::n0_dns().addr_filter(publication()))
        } else {
            builder.address_lookup(PkarrResolver::n0_dns())
        };
    }
    builder.bind().await.map_err(|_| Error::Offline)
}

#[cfg(test)]
mod tests;
