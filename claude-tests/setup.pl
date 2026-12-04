#!/usr/bin/env perl
# Test fixture for RT-Extension-RefreshExternalCF's claude-tests.
#
#   RTPATH=/opt/rt6 perl claude-tests/setup.pl              # set everything up
#   RTPATH=/opt/rt6 perl claude-tests/setup.pl --reset      # put the test ticket's lazy-field values back
#   RTPATH=/opt/rt6 perl claude-tests/setup.pl --show       # print them (JSON)
#   RTPATH=/opt/rt6 perl claude-tests/setup.pl --config [--no-plugin]
#                                                        # only rewrite the config file
#
# For a TEST RT only: it installs test data sources, writes a config file,
# creates (or takes over, by name) custom fields on the General queue and
# tickets. Run it before the tests, then restart RT. It's idempotent.
#
# What it sets up:
#   <RTPATH>/local/lib/RT/CustomFieldValues/RefreshExternalCFTest*.pm   test sources
#   <RTPATH>/etc/RT_SiteConfig.d/RefreshExternalCF-tests.pm             Plugin(), sources, lazy fields
#   <RTPATH>/var/refresh-external-cf-tests/                             source data, caches, calls.log,
#                                                                       fixture.json (ids for the tests)
#   two tickets, and two assets with an Asset Model value
# Nothing here needs any extension other than RefreshExternalCF.

use strict;
use warnings;
use File::Basename qw(dirname);
use File::Copy qw(copy);
use File::Path qw(make_path);
use File::Spec;
use JSON ();

my $RTPATH;
BEGIN { $RTPATH = $ENV{RTPATH} || '/opt/rt'; $RTPATH =~ s{/+$}{} }
use lib "$RTPATH/local/lib", "$RTPATH/lib";
use RT;

my %opt = map { $_ => 1 } @ARGV;
my $here = File::Spec->rel2abs( dirname(__FILE__) );
my $DIR  = "$RTPATH/var/refresh-external-cf-tests";
my @SOURCES = map {"RT::CustomFieldValues::RefreshExternalCFTest$_"} '', 'Scoped';

# Lazy fields (RefreshExternalCF's %RefreshExternalCFLazy).
my @LAZY = (
    'Client Orders'  => 'focus',      # per-category source
    'Vendor Orders'  => 'focus',      # source without ExternalValuesForCategory (fallback)
    'Big List'       => 'visible',
    'Clients Orders' => 'focus',      # parent Clients: multi-select
    'Account Orders' => 'focus',      # parent Accounts: checkbox list
    'Asset Model'    => 'focus',      # asset CF (asset Query Builder)
);

sub write_config {
    my %args = @_;
    make_path("$RTPATH/etc/RT_SiteConfig.d");
    my $file = "$RTPATH/etc/RT_SiteConfig.d/RefreshExternalCF-tests.pm";
    open my $fh, '>', $file or die "$file: $!";
    print $fh "# Written by RT-Extension-RefreshExternalCF claude-tests/setup.pl (test RT only).\n";
    print $fh $args{plugin} ? "Plugin('RT::Extension::RefreshExternalCF');\n" : "# Plugin('RT::Extension::RefreshExternalCF');   # off\n";
    print $fh "Set(\@CustomFieldValuesSources, " . join( ', ', map {"'$_'"} @SOURCES ) . ");\n";
    print $fh "Set(\%RefreshExternalCFLazy,\n";
    for ( my $i = 0; $i < @LAZY; $i += 2 ) { print $fh "    '$LAZY[$i]' => '$LAZY[$i+1]',\n" }
    print $fh ");\n1;\n";
    close $fh;
    return $file;
}

if ( $opt{'--config'} ) {
    print "wrote ", write_config( plugin => !$opt{'--no-plugin'} ), "\n";
    exit 0;
}

# The main test ticket's lazy-field values (what --reset puts back).
my %LAZY_VALUES = ( 'Client' => ['Acme'], 'Client Orders' => ['A-1001'], 'Vendor' => ['North'],
                    'Vendor Orders' => ['N-1'], 'Big List' => [ 'Item 03', 'Item 07' ] );

sub set_values {
    my ( $t, $name, $values ) = @_;
    my $current = $t->CustomFieldValues($name);
    while ( my $v = $current->Next ) { $t->DeleteCustomFieldValue( Field => $name, Value => $v->Content ) }
    for (@$values) { my ( $ok, $msg ) = $t->AddCustomFieldValue( Field => $name, Value => $_ ); warn "$name = $_: $msg\n" unless $ok }
}

sub fixture { JSON::decode_json( do { local ( @ARGV, $/ ) = "$DIR/fixture.json"; <> } ) }

if ( $opt{'--reset'} || $opt{'--show'} ) {
    RT::LoadConfig(); RT::Init();
    my $t = RT::Ticket->new( RT->SystemUser ); $t->Load( fixture()->{ticket} );
    if ( $opt{'--show'} ) {
        print JSON::encode_json( { map { my $n = $_; ( $n => [ map { $_->Content } @{ $t->CustomFieldValues($n)->ItemsArrayRef } ] ) } keys %LAZY_VALUES } ), "\n";
    }
    else { set_values( $t, $_, $LAZY_VALUES{$_} ) for sort keys %LAZY_VALUES; print "reset\n" }
    exit 0;
}

# ---------------------------------------------------------------- files
make_path("$RTPATH/local/lib/RT/CustomFieldValues", $DIR);
for my $class (@SOURCES) {
    ( my $file = $class ) =~ s{::}{/}g;
    copy( "$here/lib/$file.pm", "$RTPATH/local/lib/$file.pm" ) or die "copy $file.pm: $!";
}
unlink "$RTPATH/local/lib/RT/CustomFieldValues/RefreshExternalCFTestBatch.pm";    # before 6.0.1
my $config = write_config( plugin => 1 );
unlink glob("$DIR/cache-cf-*"), "$DIR/slow", "$DIR/fail", "$DIR/no-fornames", "$DIR/no-clearnames";

# Source data (the tests change parts of it).
my $o = sub { my ( $name, $category, $description ) = @_; { name => $name, ( $category ? ( category => $category ) : () ), ( $description ? ( description => $description ) : () ) } };
my %values = (
    'Department'     => [ 'Engineering', 'Finance', 'Legal', 'Sales', 'Support' ],
    'Cost Center'    => [ 'CC-100', 'CC-200', 'CC-300' ],
    'Customer'       => [ 'Acme', 'Globex' ],
    'Orders'         => [ $o->( 'A-1', 'Acme', 'Acme first' ), $o->( 'X-1', 'Acme', 'Acme flavour of X-1' ), $o->( 'G-1', 'Globex' ), $o->( 'X-1', 'Globex', 'Globex flavour of X-1' ) ],
    'Client'         => [ 'Acme', 'Globex', 'Initech' ],
    'Client Orders'  => [ $o->( 'A-1001', 'Acme' ), $o->( 'A-1002', 'Acme' ), $o->( 'G-2001', 'Globex' ), $o->( 'G-2002', 'Globex' ), $o->( 'I-3001', 'Initech' ) ],
    'Vendor'         => [ 'North', 'South' ],
    'Vendor Orders'  => [ $o->( 'N-1', 'North' ), $o->( 'N-2', 'North' ), $o->( 'S-1', 'South' ) ],
    'Big List'       => [ map { sprintf 'Item %02d', $_ } 1 .. 12 ],
    'Clients'        => [ 'Acme', 'Globex', 'Initech' ],
    'Clients Orders' => [ $o->( 'A-1', 'Acme' ), $o->( 'X-1', 'Acme', 'Acme flavour' ), $o->( 'G-1', 'Globex' ), $o->( 'X-1', 'Globex', 'Globex flavour' ), $o->( 'I-1', 'Initech' ) ],
    'Accounts'       => [ 'North', 'South', 'East' ],
    'Account Orders' => [ $o->( 'N-1', 'North' ), $o->( 'S-1', 'South', 'South one' ), $o->( 'S-2', 'South' ), $o->( 'E-1', 'East' ) ],
    'Asset Model'    => [ $o->( 'M-100', undef, 'Laptop 14"' ), $o->( 'M-200', undef, 'Desktop tower' ), $o->('M-300') ],
);
{ open my $fh, '>', "$DIR/values.json" or die "$DIR/values.json: $!"; print $fh JSON->new->pretty->canonical->encode( \%values ) }
{ open my $fh, '>', "$DIR/calls.log" or die; }

# ---------------------------------------------------------------- RT objects
RT::LoadConfig(); RT::Init();
my $queue = RT::Queue->new( RT->SystemUser ); $queue->Load('General') or die "no General queue";
my ( $SRC, $SCOPED ) = @SOURCES;

# name, values class (undef: stored in RT), MaxValues, RenderType, based on, lookup type
my $T = 'RT::Queue-RT::Ticket';
my @FIELDS = (
    [ 'Department',     $SRC,    1, 'Dropdown' ],
    [ 'Cost Center',    $SRC,    0, 'Select box' ],
    [ 'Customer',       $SRC,    1, 'Dropdown' ],
    [ 'Orders',         $SRC,    1, 'Dropdown', 'Customer' ],
    [ 'Client',         $SRC,    1, 'Dropdown' ],
    [ 'Client Orders',  $SCOPED, 1, 'Dropdown', 'Client' ],
    [ 'Vendor',         $SRC,    1, 'Dropdown' ],
    [ 'Vendor Orders',  $SRC,    1, 'Dropdown', 'Vendor' ],
    [ 'Big List',       $SRC,    0, 'Select box' ],
    [ 'Priority Level', undef,   1, 'Dropdown' ],
    [ 'Clients',        $SRC,    0, 'Select box' ],
    [ 'Clients Orders', $SCOPED, 1, 'Dropdown', 'Clients' ],
    [ 'Accounts',       $SRC,    0, 'List' ],
    [ 'Account Orders', $SCOPED, 0, 'Select box', 'Accounts' ],
    [ 'Asset Model',    $SRC,    1, 'Dropdown', undef, RT::Asset->CustomFieldLookupType ],
);
my %cf;
for my $f (@FIELDS) {
    my ( $name, $class, $max, $render, $based_on, $lookup ) = @$f;
    $lookup ||= $T;
    my $cf = RT::CustomField->new( RT->SystemUser );
    $cf->LoadByName( Name => $name, LookupType => $lookup );
    unless ( $cf->id ) {
        my ( $id, $msg ) = $cf->Create( Name => $name, Type => 'Select', MaxValues => $max, LookupType => $lookup );
        die "custom field $name: $msg" unless $id;
    }
    # Take the field over: the settings the tests expect.
    $cf->SetDisabled(0) if $cf->Disabled;
    $cf->SetMaxValues($max) if ( $cf->MaxValues // 0 ) != $max;
    $cf->SetRenderType($render) if ( $cf->RenderType // '' ) ne $render;
    my $vc = $class // 'RT::CustomFieldValues';
    if ( ( $cf->ValuesClass // 'RT::CustomFieldValues' ) ne $vc ) { my ( $ok, $msg ) = $cf->SetValuesClass($vc); die "$name: $msg" unless $ok }
    if ( $lookup eq $T ) { $cf->AddToObject($queue) unless $cf->IsAdded( $queue->id ) }
    else                 { $cf->AddToObject( RT::Catalog->new( RT->SystemUser ) ) unless $cf->IsGlobal }
    my $parent = $based_on ? $cf{$based_on}->id : 0;
    $cf->SetBasedOn($parent) if ( $cf->BasedOnObj->id || 0 ) != $parent;
    $cf{$name} = $cf;
}
# Stored in RT, with descriptions and characters that need escaping.
{
    my $pl = $cf{'Priority Level'};
    my %have = map { $_->Name => 1 } @{ $pl->Values->ItemsArrayRef };
    my $i = 0;
    for ( [ 'Low', 'Can wait' ], [ 'Normal', undef ], [ 'High (P1)', 'Same day & "urgent"' ], [ 'R&D <review>', q{Tom's queue (internal)} ] ) {
        $pl->AddValue( Name => $_->[0], Description => $_->[1], SortOrder => $i ) unless $have{ $_->[0] };
        $i++;
    }
}

# Tickets: the main test ticket and a second one for stored values.
sub ticket {
    my $subject = shift;
    my $t = RT::Ticket->new( RT->SystemUser );
    $t->LoadByCols( Subject => $subject, Queue => $queue->id );
    unless ( $t->id ) { my ( $id, undef, $msg ) = $t->Create( Queue => $queue->id, Subject => $subject ); die "ticket: $msg" unless $id }
    return $t;
}
my $main = ticket('RefreshExternalCF test ticket');
my %MAIN = ( %LAZY_VALUES, 'Department' => ['Legal'], 'Cost Center' => ['CC-100'], 'Customer' => ['Globex'], 'Orders' => ['X-1'],
             'Priority Level' => ['R&D <review>'], 'Clients' => ['Acme'], 'Clients Orders' => ['A-1'],
             'Accounts' => ['North'], 'Account Orders' => ['N-1'] );
set_values( $main, $_, $MAIN{$_} ) for sort keys %MAIN;
my $second = ticket('RefreshExternalCF stored values ticket');

# Assets with an Asset Model (the asset Query Builder lists stored values).
my @assets;
for ( [ 'RefreshExternalCF test asset 1', 'M-100' ], [ 'RefreshExternalCF test asset 2', 'M-200' ] ) {
    my ( $name, $model ) = @$_;
    my $assets = RT::Assets->new( RT->SystemUser );
    $assets->Limit( FIELD => 'Name', VALUE => $name );
    my $a = $assets->First;
    unless ($a) {
        $a = RT::Asset->new( RT->SystemUser );
        my ( $id, $msg ) = $a->Create( Name => $name, Catalog => 'General assets' );
        die "asset $name: $msg" unless $id;
    }
    set_values( $a, 'Asset Model', [$model] );
    push @assets, $a->id;
}

my %fixture = (
    ticket  => $main->id,
    ticket2 => $second->id,
    assets  => \@assets,
    queue   => $queue->id,
    cf      => { map { $_ => $cf{$_}->id } keys %cf },
    lazy    => { @LAZY },
);
{ open my $fh, '>', "$DIR/fixture.json" or die; print $fh JSON->new->pretty->canonical->encode( \%fixture ) }

print "Set up: tickets #$fixture{ticket} and #$fixture{ticket2}, ", scalar( keys %cf ), " custom fields.\n";
print "Wrote $config; restart RT before running the tests.\n";
